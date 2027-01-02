ou-bot by tac1ttales (https://github.com/tac1ttales/ou-bot, commit 423d2a9), used with the author's permission. It has no licence file, so ask before sharing it elsewhere.

`bridge.cpp` and `build.sh` go in a `web/` folder inside a checkout of ou-bot. `web/build.sh OUT DATA` needs Emscripten and writes `oubot.js`, `oubot.wasm` and `oubot.data`, which belong in this repo's `web/`.
DATA holds these files from ou-bot's `data/`: `gen9/`, `human/gen9ou/human_model.txt`, `masters/gen9ou/practice/`, `mastery/gen9ou/styles/`, `meta/gen9ou/{frameworks.txt,latest.json,sets.json,tera.txt}`, `weights/gen9ou.txt`, `weights/gen9ou-late.txt`.
