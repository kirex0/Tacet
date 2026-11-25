# Artwork sources

The README and report artwork in `docs/assets` is generated, so that every image uses the same mascot as the web GUI (`gui/src/mascot-figure.tsx`) and the same colours as the built-in Tacet theme (`themes/tacet.json`). Text is turned into outlines, so the images look the same whatever fonts the reader has.

You need Python 3, the Inter and JetBrains Mono fonts, and two packages:

```bash
pip install fonttools uharfbuzz
python3 docs/assets/source/build.py docs/assets   # the banner and the mascot poses
python3 docs/assets/source/tui.py docs/assets     # the terminal UI picture
```

The font paths at the top of `textpath.py` and `tui.py` are where Ubuntu installs them; change them if yours differ.

The mascot moves with the same keyframes as the GUI, and keeps still for readers who ask their system for reduced motion.
