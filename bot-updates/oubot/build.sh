#!/bin/bash
# Builds ou-bot for the browser: web/build.sh OUT_DIR DATA_DIR (needs emscripten). One thread; the game data goes in oubot.data.
set -e; cd "$(dirname "$0")/.."; OUT=$1; DATA=$2
CORE="json dex damage simulator evaluation network move_network game_plan style_facts search fog mastery lessons luck circles pace settings set_predictor damage_clues outcome_clues playstyle synergy themes frameworks human_model reply_model habit_model expectation battle_view surprises disguise bots teams legal battle_room account click_delay opponent_memory skill replay_reader play_reader regulars"
em++ -O3 -msimd128 -std=c++20 -fwasm-exceptions -Iinclude web/bridge.cpp $(for c in $CORE; do echo src/$c.cpp; done) -lembind -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker,node \
 -s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=33554432 -s STACK_SIZE=4194304 -s EXPORTED_RUNTIME_METHODS=HEAPU8 --preload-file $DATA@/data -o $OUT/oubot.js
