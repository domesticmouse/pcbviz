# KiCad Board Fixtures

This directory contains 9 bundled KiCad 10 `.kicad_pcb` board fixtures (with sibling `.kicad_pro` project files) used by `pcbviz` for interactive visualization, autorouting verification, and web deployment:

| Fixture | Layers | Size (mm) | Summary |
| :--- | :---: | :---: | :--- |
| `combined_unit` | 4 | 270.0 x 108.0 | Konstruct-8 Combined Unit 54 HP (564 footprints, 312 nets) |
| `drum_sequencer` | 2 | 170.4 x 108.0 | Konstruct-8 Sequencer (264 footprints, 188 nets) |
| `drum_sequencer_riser` | 2 | 97.8 x 27.6 | Konstruct-8 Sequencer MX Riser (10 footprints, 11 nets) |
| `envelope_follower` | 2 | 30.0 x 108.0 | Eurorack Envelope Follower (83 footprints, 48 nets) |
| `fm_drum` | 2 | 78.9 x 108.0 | Konstruct-8 FM Drum (163 footprints, 93 nets) |
| `hi_hat` | 2 | 38.3 x 108.0 | Konstruct-8 Hi-Hat (126 footprints, 70 nets) |
| `kick_drum` | 2 | 48.5 x 108.0 | Konstruct-8 Kick Drum (99 footprints, 52 nets) |
| `output_mixer_2` | 2 | 58.6 x 108.0 | Konstruct-8 Output Mixer 2 (92 footprints, 52 nets) |
| `snare_drum` | 2 | 48.5 x 108.0 | Konstruct-8 Snare Drum (118 footprints, 64 nets) |

## How `pcbviz` Consumes These Fixtures

- **Desktop (`desktop`):** Reads uncompressed board files directly from `fixtures/kicad/<name>.kicad_pcb`.
- **Web (`web/build.sh`):** Deterministically pre-compresses each `*.kicad_pcb` file with `gzip -n -9` into `dist/fixtures/kicad/<name>.kicad_pcb.gz` for static hosting.
