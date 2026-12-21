import json
import os
import shutil

BASE_DIR = r"C:\Users\Tze Hin\.gemini\antigravity\scratch\hk-flood-3d"
DATA_DIR = os.path.join(BASE_DIR, "data")
PNG_SIG = b"\x89PNG\r\n\x1a\n"


def pack_directory(src_dir, pack_path, idx_path, key_fn):
    entries = []
    for root, _, files in os.walk(src_dir):
        for fname in sorted(files):
            if not fname.lower().endswith(".png"):
                continue
            fpath = os.path.join(root, fname)
            rel = os.path.relpath(fpath, src_dir).replace("\\", "/")
            entries.append((key_fn(rel), fpath))

    entries.sort(key=lambda x: x[0])
    idx = {}
    offset = 0
    with open(pack_path, "wb") as out_f:
        for key, fpath in entries:
            with open(fpath, "rb") as in_f:
                blob = in_f.read()
            if not blob.startswith(PNG_SIG):
                raise ValueError(f"Invalid PNG header in {fpath}")
            out_f.write(blob)
            length = len(blob)
            idx[key] = [offset, length]
            offset += length

    with open(idx_path, "w", encoding="utf-8") as jf:
        json.dump(idx, jf, separators=(",", ":"))

    # Read-back verification of EVERY packed entry
    with open(pack_path, "rb") as pf:
        for key, (off, ln) in idx.items():
            pf.seek(off)
            head = pf.read(8)
            if head != PNG_SIG:
                raise AssertionError(f"Read-back PNG signature failed for {key}")

    print(
        f"Packed {len(idx)} files -> {os.path.basename(pack_path)} "
        f"({os.path.getsize(pack_path) / (1024 * 1024):.2f} MB) + "
        f"{os.path.basename(idx_path)} ({os.path.getsize(idx_path) / 1024:.1f} KB)"
    )
    return len(idx)


def main():
    tiles_dir = os.path.join(DATA_DIR, "lidar_tiles")
    lod2_dir = os.path.join(DATA_DIR, "lidar_lod2")

    if os.path.isdir(tiles_dir):
        pack_directory(
            tiles_dir,
            os.path.join(DATA_DIR, "lidar_tiles.pack"),
            os.path.join(DATA_DIR, "lidar_tiles.idx.json"),
            lambda rel: rel[:-4],  # "10/835/446.png" -> "10/835/446"
        )
        shutil.rmtree(tiles_dir)
        print("Removed unpacked data/lidar_tiles/")

    if os.path.isdir(lod2_dir):
        pack_directory(
            lod2_dir,
            os.path.join(DATA_DIR, "lidar_lod2.pack"),
            os.path.join(DATA_DIR, "lidar_lod2.idx.json"),
            lambda rel: rel[:-4],  # "14_8.png" -> "14_8"
        )
        shutil.rmtree(lod2_dir)
        print("Removed unpacked data/lidar_lod2/")

    nojekyll_path = os.path.join(BASE_DIR, ".nojekyll")
    with open(nojekyll_path, "wb") as f:
        f.write(b"")
    print(f"Created {nojekyll_path}")


if __name__ == "__main__":
    main()
