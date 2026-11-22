# Study tool shell functions. Source from ~/.zshrc:
#   source /path/to/vercel_textviewer/local_feed/study_tools.zsh
#
# Paths are resolved from this file's own location, so the same file works on
# macOS and WSL wherever the repos are cloned, as long as vercel_textviewer and
# vercel_flashcards sit in the same parent folder. Override with STUDY_CODE.

_study_tools_dir="${${(%):-%x}:A:h}"
: "${STUDY_CODE:=${_study_tools_dir:h:h}}"
unset _study_tools_dir

# Live folder feed: openfeed [folder] [--stop|--status|--no-open|...]
openfeed() {
  command python3 "$STUDY_CODE/vercel_textviewer/local_feed/server.py" "$@"
}

# Flashcards: openflashcards [folder|file.csv] [--vocab|--tts] [--no-open]
openflashcards() {
  command python3 "$STUDY_CODE/vercel_flashcards/tools/open_flashcards.py" "$@"
}
