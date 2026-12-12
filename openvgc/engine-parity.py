"""Reference side of the engine parity check (openvgc/engine-parity.mjs runs this, then replays it on the WASM build).

Runs openVGCengine's Python vgc_engine (the parity-patched build) and writes everything the WASM engine must reproduce:
  - dex functions over every id (and lookups of every Showdown name the caller passes in),
  - set_stats for the Reg M-D / M-C / Reg I format-bucket team sheets,
  - BattlePool: register_team + sheet_ids, reset, a few hundred battles stepped to the end with recorded random-legal
    and greedy actions (sha256 of observe / masks / status / turns / calc after every round), copy_from, set_spreads,
    set_sets, mask_hidden, open/closed sheets, shown_sets, hidden_bench, inspect and dump,
  - load_state from snapshots built out of mid-battle states, then observe and a few recorded steps.

  <python> openvgc/engine-parity.py --engine <dir holding vgc_engine> --src <openVGCengine src> --names names.json --out ref.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--engine", required=True)
ap.add_argument("--src", required=True)
ap.add_argument("--names", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--battles", type=int, default=300)
ap.add_argument("--snapshots", type=int, default=200)
ap.add_argument("--seed", type=int, default=1)
ap.add_argument("--fixture", default="", help="also write the small fixture tests/openvgc-engine.test.mjs checks")
ARGS = ap.parse_args()
sys.path.insert(0, str(Path(ARGS.engine).resolve()))
sys.path.insert(0, str(Path(ARGS.src, "trainer").resolve()))

import numpy as np  # noqa: E402
import vgc_engine as ve  # noqa: E402
from vgc_trainer.showdown.teams import parse_paste  # noqa: E402

FMT = "gen9championsvgc2026regmd"
BUCKETS = {"gen9championsvgc2026regmd": FMT, "gen9championsvgc2026regmc": "gen9championsvgc2026regmc", "gen9vgc2025regi": "gen9vgc2025regi"}
WEATHER = {"None": 0, "Sun": 1, "Rain": 2, "Sand": 3, "Snow": 4, "Hail": 5, "DesolateLand": 6, "PrimordialSea": 7, "DeltaStream": 8}
TERRAIN = {"None": 0, "Electric": 1, "Grassy": 2, "Misty": 3, "Psychic": 4}


def h(*arrays) -> str:
    m = hashlib.sha256()
    for a in arrays:
        m.update(np.ascontiguousarray(a).tobytes())
    return m.hexdigest()


def plain(o):
    """pyo3 returns Vec<u8> as bytes and tuples as tuples; JSON (and the WASM build) has lists."""
    if isinstance(o, (bytes, bytearray)):
        return list(o)
    if isinstance(o, (list, tuple)):
        return [plain(x) for x in o]
    if isinstance(o, dict):
        return {k: plain(v) for k, v in o.items()}
    return o


def attempt(f, *a):
    try:
        return {"ok": f(*a)}
    except Exception as e:  # noqa: BLE001
        return {"err": f"{type(e).__name__}: {e}"}


def dex(names: dict) -> dict:
    out = {"constants": {k: getattr(ve, k) for k in ("OBS_VERSION", "CALC_FEATURES", "ENGINE_BUILD", "FIELD_FEATURES", "MON_TOKENS", "MON_IDS",
                                                     "MON_FEATURES", "HISTORY_LEN", "EVENT_FIELDS", "SPECIES_VOCAB", "ITEM_VOCAB", "ABILITY_VOCAB",
                                                     "MOVE_VOCAB", "TYPE_VOCAB", "SLOT_ACTIONS", "SWITCH_BASE", "PASS_ACTION", "ROSTER_SIZE",
                                                     "BROUGHT_SIZE")}}
    look = {}
    for kind, kind_names in names.items():
        look[kind] = {n: ve.lookup(kind, n) for n in kind_names}
    look["zmove"] = {n: ve.lookup("zmove", n) for n in names["move"]}
    out["lookup"] = look
    moves = []
    for m in range(1, ve.MOVE_VOCAB):
        moves.append([attempt(ve.max_pp, m), attempt(ve.max_pp, m, FMT), attempt(ve.max_pp, m, "gen9vgc2025regi"),
                      ve.move_target(m), ve.move_category(m), ve.move_choice_target(m), ve.z_base_move(m)])
    out["moves"] = moves
    species = []
    for s in range(1, ve.SPECIES_VOCAB):
        ab = ve.species_ability(s)
        species.append([list(ve.species_types(s)), list(ve.species_types(s, "gen9vgc2025regi")), ab,
                        list(ve.species_types(s, None, ab, 0)), list(ve.species_types(s, FMT, ab, 0))])
    out["species"] = species
    mega = []
    for i in range(1, ve.ITEM_VOCAB):
        for s in range(1, ve.SPECIES_VOCAB):
            f = ve.mega_forme(i, s)
            if f:
                mega.append([i, s, f])
    out["mega"] = mega
    # Rayquaza's Dragon Ascent Mega (moves matter) in a format that has it.
    ray, da = ve.lookup("species", "Rayquaza"), ve.lookup("zmove", "Dragon Ascent")
    out["mega_moves"] = [[f, attempt(ve.mega_forme, 0, ray, [da], f)] for f in (None, FMT, "gen6vgc2015", "gen7vgc2019")]
    z = []
    for item in range(1, ve.ITEM_VOCAB):
        for s in (ve.lookup("species", n) for n in ("Pikachu", "Eevee", "Snorlax", "Decidueye", "Incineroar", "Tapu Koko", "Lycanroc")):
            moves4 = [ve.lookup("zmove", n) for n in ("Thunderbolt", "Last Resort", "Giga Impact", "Spirit Shackle")]
            c = attempt(ve.z_capable, item, s, moves4, "gen7vgc2019")
            if c.get("ok"):
                z.append([item, s, [ve.z_move_of(item, s, m, "gen7vgc2019") for m in moves4]])
    out["z"] = z
    return out


def load_buckets(src: Path) -> dict:
    out = {}
    for bucket, fmt in BUCKETS.items():
        teams = json.loads((src / "data" / "format_buckets" / f"{bucket}.json").read_text(encoding="utf8"))["teams"]
        out[bucket] = {"format": fmt, "teams": [parse_paste(t["src"]) for t in teams]}
    return out


def set_stats_all(buckets: dict) -> list:
    rows = []
    for bucket, b in buckets.items():
        for t, team in enumerate(b["teams"]):
            for k, s in enumerate(team):
                sp = ve.lookup("species", s["species"])
                rows.append([bucket, t, k, sp, attempt(lambda: list(ve.set_stats(s, sp, b["format"])))])
    return rows


def obs_arrays(n):
    return (np.zeros(n * ve.FIELD_FEATURES, np.float32), np.zeros(n * ve.MON_TOKENS * ve.MON_IDS, np.int32),
            np.zeros(n * ve.MON_TOKENS * ve.MON_FEATURES, np.float32), np.zeros(n * ve.HISTORY_LEN * ve.EVENT_FIELDS, np.int32))


def state_hashes(pool, n, guesses: bool) -> dict:
    out = {}
    for side in (0, 1):
        o = obs_arrays(n)
        pool.observe(side, *o)
        out[f"obs{side}"] = h(*o)
    a = np.zeros(n * 4, np.uint32)
    mg = np.zeros(n * 4, np.bool_)
    tm = np.zeros(n * 2, np.bool_)
    ms = np.zeros(n * 2, np.uint8)
    g = np.zeros(n * 4, np.uint32)
    f = np.zeros(n * 4, np.uint32)
    k = np.zeros(n * 4, np.uint8)
    pool.masks(a, mg, tm, ms, g, f, k)
    out["masks"] = h(a, mg, tm, ms, g, f, k)
    st = np.zeros(n, np.int8)
    pool.status(st)
    out["status"] = h(st)
    out["turns"] = [int(x) for x in pool.turns()]
    if guesses:
        for side in (0, 1):
            c = np.zeros(n * ve.CALC_FEATURES, np.float32)
            pool.calc(side, c)
            out[f"calc{side}"] = h(c)
    return out


def read_masks(pool, n):
    a = np.zeros(n * 4, np.uint32)
    mg = np.zeros(n * 4, np.bool_)
    tm = np.zeros(n * 2, np.bool_)
    ms = np.zeros(n * 2, np.uint8)
    g = np.zeros(n * 4, np.uint32)
    f = np.zeros(n * 4, np.uint32)
    k = np.zeros(n * 4, np.uint8)
    pool.masks(a, mg, tm, ms, g, f, k)
    return a, g, f, tm


def random_row(rng, a, g, f, i):
    row = []
    for side in (0, 1):
        for slot in (0, 1):
            j = i * 4 + side * 2 + slot
            legal = [x for x in range(ve.SLOT_ACTIONS) if (int(a[j]) >> x) & 1]
            act = rng.choice(legal) if legal else ve.PASS_ACTION
            gim = 1 if (int(f[j]) >> act) & 1 or ((int(g[j]) >> act) & 1 and rng.random() < 0.5) else 0
            row += [act, gim]
    return row


def play(pool, n, rng, rounds_max, record: list, guesses: bool, greedy_side_every: int = 3) -> None:
    """Steps every battle of the pool one battle at a time (step(actions, only=[i])), recording the actions used."""
    for rnd in range(rounds_max):
        st = np.zeros(n, np.int8)
        pool.status(st)
        live = [i for i in range(n) if st[i] == -1]
        if not live:
            break
        a, g, f, tm = read_masks(pool, n)
        greedy = np.zeros(n * 4, np.int32)
        gseed = rng.getrandbits(62)
        pool.greedy_actions(0, gseed, greedy)
        actions = np.zeros(n * 8, np.int32)
        steps = []
        for i in live:
            row = None
            for tries in range(40):
                cand = random_row(rng, a, g, f, i)
                if tries == 0 and (i + rnd) % greedy_side_every == 0 and tm[i * 2]:
                    cand[0:4] = [int(x) for x in greedy[i * 4:i * 4 + 4]]
                actions[i * 8:(i + 1) * 8] = cand
                try:
                    pool.step(actions, [i])
                    row = cand
                    break
                except ValueError:
                    continue
            steps.append([i, row])
        errors = pool.errors()
        record.append({"greedy_seed": str(gseed), "greedy": h(greedy), "steps": steps, "errors": errors, "hash": state_hashes(pool, n, guesses)})


def guesses_for(team: list[dict], bring: list[int]) -> list:
    out = []
    for r in bring:
        s = team[r]
        ev = s.get("evs", {})
        out.append([s.get("nature", ""), [ev.get(k, 0) for k in ("hp", "atk", "def", "spa", "spd", "spe")], s.get("ability", "")])
    return out


def snapshot_from(pool, i, teams_pair, bring, teams, rng) -> dict | None:
    st = plain(pool.inspect(i))
    if st["pending"] != "turn":
        return None
    sides = []
    for side, sd in enumerate(st["sides"]):
        mons = []
        for k, m in enumerate(sd["mons"]):
            base = teams[teams_pair[side]][bring[side][k]]
            sp = ve.lookup("species", m["species"])
            d = {"species": sp, "hp": m["hp"], "status": m["status"], "boosts": m["boosts"],
                 "moves": [ve.lookup("zmove", x) if x else 0 for x in m["moves"]], "pp": m["pp"], "revealed": rng.random() < 0.7}
            if sp != ve.lookup("species", base["species"]):
                d["mega"] = True
            if m["item"]:
                d["item"] = ve.lookup("item", m["item"])
            else:
                d["item"] = 0
            if m["ability"]:
                d["ability"] = ve.lookup("ability", m["ability"])
            if rng.random() < 0.2:
                d["confusion"] = rng.randint(0, 3)
            if rng.random() < 0.2:
                d["taunt"] = rng.randint(0, 3)
            if rng.random() < 0.1:
                d["hp_frac"] = round(rng.random(), 3)
                d.pop("hp")
            mons.append(d)
        c = sd["conds"]
        sides.append({"active": sd["active"][:2], "mega_used": sd["mega_used"], "conds": {k: c[k] for k in ("tailwind", "reflect", "light_screen", "aurora_veil")},
                      "mons": mons})
    f = st["field"]
    snap = {"teams": list(teams_pair), "bring": [list(b) for b in bring], "turn": st["turn"],
            "field": {"weather": WEATHER.get(f["weather"], 0), "weather_turns": f["weather_turns"], "terrain": TERRAIN.get(f["terrain"], 0),
                      "terrain_turns": f["terrain_turns"], "trick_room": f["trick_room"], "gravity": f["gravity"]},
            "sides": sides,
            "history": [(e[0], e[1], e[2], e[3], e[4]) for e in st["events"][-16:] if 1 <= e[0] <= 7],
            "open_sheets": rng.random() < 0.3}
    return snap


def battles(buckets: dict) -> dict:
    rng = random.Random(ARGS.seed)
    teams = buckets["gen9championsvgc2026regmd"]["teams"]
    n = ARGS.battles
    pool = ve.BattlePool(n)
    tids = [pool.register_team(t, FMT) for t in teams]
    sheet = {}
    for tid in tids:
        for flags in ((False, False, False), (True, False, False), (True, True, False), (True, False, True)):
            o = np.zeros(ve.ROSTER_SIZE * ve.MON_IDS, np.int32)
            pool.sheet_ids(tid, o, *flags)
            sheet[f"{tid}:{int(flags[0])}{int(flags[1])}{int(flags[2])}"] = o.tolist()
    pairs = [[rng.randrange(len(tids)), rng.randrange(len(tids))] for _ in range(n)]
    brings = [[rng.sample(range(6), 4), rng.sample(range(6), 4)] for _ in range(n)]
    seeds = [rng.getrandbits(62) for _ in range(n)]
    pool.reset(list(range(n)), [tuple(p) for p in pairs], brings, seeds)
    guesses = {side: [guesses_for(teams[pairs[i][1 - side]], brings[i][1 - side]) for i in range(n)] for side in (0, 1)}
    for side in (0, 1):
        pool.set_guesses(list(range(n)), side, [[(a, b, c) for a, b, c in g] for g in guesses[side]])
    record = [{"hash": state_hashes(pool, n, True)}]
    # Snapshots and a copy of the pool at round 4.
    play(pool, n, rng, 4, record, True)
    copy = ve.BattlePool(n)
    copy_seeds = [rng.getrandbits(62) for _ in range(n)]
    copy.copy_from(pool, list(range(n)), list(range(n)), copy_seeds)
    snaps = []
    for i in range(n):
        if len(snaps) >= ARGS.snapshots:
            break
        s = snapshot_from(pool, i, pairs[i], brings[i], teams, rng)
        if s is not None:
            snaps.append({"battle": i, "snap": s, "seed": str(rng.getrandbits(62))})
    play(pool, n, rng, 200, record, True)
    final = []
    for i in range(n):
        final.append({"inspect": plain(pool.inspect(i)), "dump": pool.dump(i), "shown": plain([pool.shown_sets(i, 0), pool.shown_sets(i, 1)])})
    # The copy: hidden-info edits, then play on.
    copy_rec = [{"hash": state_hashes(copy, n, False)}]
    hb = [list(x) for x in copy.hidden_bench(list(range(n)), 1)]
    idx = list(range(0, n, 2))
    copy.set_spreads(idx, 1, [[("Modest", [32, 0, 2, 32, 0, 0])] * 4 for _ in idx])
    copy.set_open_sheets(list(range(0, n, 3)), True)
    copy.set_closed_sheets(list(range(1, n, 3)), True)
    copy_rec.append({"hash": state_hashes(copy, n, False)})
    alt = [copy.register_team([dict(s, nature="Bold", evs={"hp": 32, "def": 32}) for s in t], FMT) for t in teams]  # same species, other spreads
    ss_idx = list(range(1, n, 4))
    try:
        copy.set_sets(ss_idx, 1, [alt[pairs[i][1]] for i in ss_idx])
        set_sets_err = None
    except Exception as e:  # noqa: BLE001
        set_sets_err = f"{type(e).__name__}: {e}"
    copy_rec.append({"hash": state_hashes(copy, n, False), "set_sets_err": set_sets_err})
    mh_idx = [i for i in range(n) if len(hb[i]) > 0][:60]
    mh_bench = []
    for i in mh_idx:
        used = set(brings[i][1])
        spare = [r for r in range(6) if r not in used]
        mh_bench.append([(hb[i][0], spare[0])] if spare else [])
    try:
        copy.mask_hidden(pool, mh_idx, 1, [pairs[i][1] for i in mh_idx], mh_bench, True)
        mh_err = None
    except Exception as e:  # noqa: BLE001
        mh_err = f"{type(e).__name__}: {e}"
    copy_rec.append({"hash": state_hashes(copy, n, False), "mask_hidden_err": mh_err})
    play(copy, n, rng, 200, copy_rec, False)
    # load_state
    loads = []
    lp = ve.BattlePool(1)
    for t in teams:
        lp.register_team(t, FMT)
    for s in snaps:
        r = {"battle": s["battle"]}
        try:
            lp.load_state(0, s["snap"], int(s["seed"]))
            r["hash"] = state_hashes(lp, 1, False)
            r["inspect"] = plain(lp.inspect(0))
            rec = []
            play(lp, 1, rng, 3, rec, False)
            r["play"] = rec
        except Exception as e:  # noqa: BLE001
            r["err"] = f"{type(e).__name__}: {e}"
        loads.append(r)
    # step_scripted (the live search's forced-draw lines) on the first loaded snapshots.
    sp = ve.BattlePool(1)
    for t in teams:
        sp.register_team(t, FMT)
    scripted = []
    for s, L in zip(snaps, loads):
        if "err" in L or len(scripted) >= 60:
            continue
        sp.load_state(0, s["snap"], int(s["seed"]))
        g = [np.zeros(4, np.int32), np.zeros(4, np.int32)]
        sp.greedy_actions(0, 7, g[0])
        sp.greedy_actions(1, 9, g[1])
        acts = [[[int(x[0]), int(x[1])], [int(x[2]), int(x[3])]] for x in g]
        ovr = [] if len(scripted) % 2 == 0 else [(2, 0, 0, 255, 0, 1), (3, 2, 0, 255, 0, 0)]
        r = {"battle": s["battle"], "actions": acts, "overrides": [list(o) for o in ovr]}
        r.update(attempt(lambda: plain(sp.step_scripted(0, acts, ovr))))
        r["hash"] = state_hashes(sp, 1, False)
        scripted.append(r)
    return {"n": n, "scripted": scripted, "pairs": pairs, "brings": brings, "seeds": [str(x) for x in seeds], "guesses": guesses, "sheet_ids": sheet,
            "record": record, "final": final, "copy_seeds": [str(x) for x in copy_seeds], "hidden_bench": hb,
            "spreads_idx": idx, "set_sets_idx": ss_idx, "mask_hidden": {"idx": mh_idx, "bench": mh_bench}, "copy_record": copy_rec,
            "snapshots": snaps, "loads": loads}


def fixture(buckets: dict, d: dict) -> dict:
    teams = buckets[FMT]["teams"][:2]
    fx = {"engine_build": ve.ENGINE_BUILD, "format": FMT, "constants": d["constants"], "teams": teams,
          "lookup": {kind: {x: ve.lookup(kind, x) for x in names} for kind, names in {
              "species": ["Charizard", "Incineroar", "Sneasler", "Floette-Eternal", "nonsense"], "move": ["Fake Out", "Protect", "Tailwind", "Make It Rain"],
              "item": ["Charizardite Y", "Sitrus Berry", "Focus Sash"], "ability": ["Intimidate", "Prankster", "Special Order"]}.items()},
          "moves": {str(m): d["moves"][m - 1] for m in (1, 100, 300, 600)}, "species": {str(x): d["species"][x - 1] for x in (1, 6, 400, 1000)},
          "mega": d["mega"][:10],
          "set_stats": [[k, ve.lookup("species", s["species"]), list(ve.set_stats(s, ve.lookup("species", s["species"]), FMT))] for k, s in enumerate(teams[0])]}
    pool = ve.BattlePool(1)
    for t in teams:
        pool.register_team(t, FMT)
    pool.reset([0], [(0, 1)], [[[0, 1, 2, 3], [0, 1, 2, 3]]], [12345])
    o = obs_arrays(1)
    pool.observe(0, *o)
    fx["observe"] = [x.tolist() for x in o]
    g = [np.zeros(4, np.int32), np.zeros(4, np.int32)]
    pool.greedy_actions(0, 7, g[0])
    pool.greedy_actions(1, 9, g[1])
    fx["greedy"] = [x.tolist() for x in g]
    pool.step(np.concatenate(g).astype(np.int32))
    fx["after_step"] = state_hashes(pool, 1, False)
    return fx


def main():
    names = json.loads(Path(ARGS.names).read_text(encoding="utf8"))
    src = Path(ARGS.src)
    buckets = load_buckets(src)
    out = {"engine_build": ve.ENGINE_BUILD, "dex": dex(names), "buckets": buckets, "set_stats": set_stats_all(buckets), "pool": battles(buckets)}
    Path(ARGS.out).write_text(json.dumps(out), encoding="utf8")
    if ARGS.fixture:
        Path(ARGS.fixture).write_text(json.dumps(fixture(buckets, out["dex"])), encoding="utf8")
    print(json.dumps({"out": ARGS.out, "battles": ARGS.battles, "snapshots": len(out["pool"]["snapshots"]),
                      "loads_ok": sum("err" not in x for x in out["pool"]["loads"])}))


if __name__ == "__main__":
    main()
