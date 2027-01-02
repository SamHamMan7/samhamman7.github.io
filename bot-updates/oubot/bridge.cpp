// ou-bot in the browser: one battle at a time, one thread, the bot's own default settings (see src/main.cpp).
#include <emscripten/bind.h>
#include <memory>
#include <string>

#include "battle_room.h"
#include "frameworks.h"
#include "mastery.h"
#include "settings.h"

namespace {
struct Engine {
    const rules::Rules rules = *rules::find_rules("gen9ou");
    Dex dex{"data/gen9", rules};
    Simulator sim{dex};
    SetPredictor sets{dex};
    std::shared_ptr<const Frameworks> frameworks = loadFrameworks(dex, sets);
    HumanModel people;
    std::shared_ptr<const PeopleModels> expectPeople = loadPeople(dex);
};
std::unique_ptr<Engine> engine;
std::unique_ptr<Bot> bot;
std::unique_ptr<BattleRoom> room;
std::string answer;

std::string start(const std::string& packed, const std::string& name, int seed, int ms, int off) {
    try {
        if (!engine) engine = std::make_unique<Engine>();
        Engine& e = *engine;
        SearchOptions s;
        s.milliseconds = ms; s.threads = 1; s.worldsPerThread = 4; s.seed = static_cast<uint64_t>(seed); s.evalScale = 90;
        s.weights = chooseWeights("learned", "gen9ou"); if (!(off & 16)) s.lateWeights = loadLateWeights("gen9ou"); if (off & 32) s.weights = Weights();
        s.leaveCircles = true; s.scout = (off & 4) ? 0 : kScoutTeams; s.scoutTrees = 1; s.borrow = 8; s.frameworks = (off & 1) ? nullptr : e.frameworks;
        if (!(off & 8) && useHumanGuide(s, e.sim, e.people)) {
            s.people = [&e](const State& st, int side, const ChoiceList& c, int rating) { return e.people.chances(e.sim, st, side, c, rating); };
            s.guideWeight = kGuidePercent / 100.0;
        }
        s.exploration = kExplorePercent / 100.0; s.expectPeople = e.expectPeople; s.replyShare = kReplyPercent / 100.0;
        auto masteries = std::make_shared<std::vector<Mastery>>(loadMasteries("data/masters/gen9ou/practice"));
        for (Mastery& m : loadMasteries("data/mastery/gen9ou/styles")) masteries->push_back(std::move(m));
        if (!(off & 2) && !masteries->empty()) s.masteries = masteries;
        room.reset(); bot = makeBot("search", e.sim, e.sets, s);
        room = std::make_unique<BattleRoom>(e.dex, *bot, "battle-gen9ou-1", name, parseTeam(packed), true);
        return "";
    } catch (const std::exception& x) { return x.what(); }
}
// Battle lines in, the bot's choice out ("" when nothing is asked).
std::string feed(const std::string& text) {
    answer.clear();
    if (room) room->handle(splitString(text, '\n'), [](const std::string& m) { answer = m; });
    return answer;
}
std::string lastLog() { return room ? room->record().log : ""; }
}  // namespace
EMSCRIPTEN_BINDINGS(oubot) { emscripten::function("start", &start); emscripten::function("feed", &feed); emscripten::function("log", &lastLog); }
