#!/usr/bin/env python3
"""Add a model you trained to TakeTwo: copies a converted MLX VoxCPM2 folder (training/convert_mlx.py) into the library.

  backend/.venv/bin/python -B scripts/install_model.py <mlx_dir>

It goes to TAKETWO_DATA, or data/ in this folder, and shows as "Studio · Filipino" unless --id/--name say otherwise.
"""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="the converted MLX model folder")
    parser.add_argument("--id", default="studio-filipino", help="folder name in the library (default: %(default)s)")
    parser.add_argument("--name", default="Studio · Filipino", help="name shown in the app (default: %(default)s)")
    parser.add_argument("--languages", nargs="+", default=["tl", "en"], help="language codes (default: tl en)")
    parser.add_argument("--license", default="Apache-2.0", help="default: %(default)s, VoxCPM2's own")
    args = parser.parse_args(argv)
    from app import engines

    try:
        dest = engines.install_local(args.source, args.id, args.name, args.languages, args.license)
    except (OSError, ValueError) as e:
        print(f"Not installed: {e}", file=sys.stderr)
        return 1
    print(f"Installed {args.name} in {dest}\nReopen the Models page to see it.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
