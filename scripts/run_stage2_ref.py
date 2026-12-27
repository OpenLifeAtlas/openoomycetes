#!/usr/bin/env python3
"""Run Stage 2 compleasm (oomycota_odb12, n=3,463 BUSCOs) on a focused subset
(default: the 8 RefOomyceteGenomes), checkpointing cleanly and updating
data/assembly_qc_stage2.tsv + manifest.json + site/data/portal_index.json after each genome.
"""

from __future__ import annotations

import argparse
import csv
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import qc_pipeline as qp  # noqa: E402

STAGE2_DIR = qp.QC_DIR / "compleasm_stage2"
STAGE2_JSONL = qp.QC_DIR / "assembly_qc_stage2.jsonl"
STAGE2_QC_TSV = qp.QC_DIR / "assembly_qc_stage2.tsv"
STAGE2_DATA_TSV = ROOT / "data" / "assembly_qc_stage2.tsv"

FIELDS = [
    "assembly_id",
    "insdc_accession",
    "species",
    "order",
    "strain_isolate",
    "lineage",
    "compleasm_C_pct",
    "compleasm_S_pct",
    "compleasm_D_pct",
    "compleasm_F_pct",
    "compleasm_I_pct",
    "compleasm_M_pct",
    "compleasm_total_genes",
    "compleasm_summary",
    "compleasm_sec",
    "status",
    "error",
]


def load_done(path: Path) -> dict[str, dict[str, Any]]:
    done: dict[str, dict[str, Any]] = {}
    if not path.exists():
        return done
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        if rec.get("status") == "ok":
            done[rec["assembly_id"]] = rec
    return done


def write_tsvs(done: dict[str, dict[str, Any]]) -> None:
    rows = sorted(done.values(), key=lambda r: (r.get("order", ""), r.get("species", ""), r.get("insdc_accession", "")))
    for out_path in (STAGE2_QC_TSV, STAGE2_DATA_TSV):
        out_path.parent.mkdir(parents=True, exist_ok=True)
        with out_path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=FIELDS, delimiter="\t", extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)


def rebuild_portal() -> None:
    subprocess.run([sys.executable, str(ROOT / "scripts" / "update_manifest.py")], check=True)
    subprocess.run([sys.executable, str(ROOT / "scripts" / "build_site.py")], check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lineage", default="oomycota_odb12")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--accessions", nargs="*", help="Optional explicit accessions (default: 8 RefOomyceteGenomes).")
    parser.add_argument("--no-rebuild", action="store_true", help="Skip updating manifest/site after each genome.")
    args = parser.parse_args()

    all_rows = qp.load_genomes(qp.GENOMES_TSV)
    if args.accessions:
        allow = set(args.accessions)
        targets = [r for r in all_rows if r["insdc_accession"] in allow]
    else:
        targets = [r for r in all_rows if r["is_reference"] == "true"]

    # Sort smallest-first so early checkpoints finish quickly.
    qc1_size: dict[str, int] = {}
    qc1_path = ROOT / "data" / "assembly_qc_stage1.tsv"
    if qc1_path.exists():
        with qc1_path.open("r", encoding="utf-8") as h:
            for r in csv.DictReader(h, delimiter="\t"):
                if r.get("total_bp"):
                    qc1_size[r["insdc_accession"]] = int(r["total_bp"])
    targets.sort(key=lambda r: qc1_size.get(r["insdc_accession"], 10**9))

    STAGE2_DIR.mkdir(parents=True, exist_ok=True)
    qp.TMP_DIR.mkdir(parents=True, exist_ok=True)
    done = load_done(STAGE2_JSONL)
    todo = [r for r in targets if r["assembly_id"] not in done]

    print(f"Stage 2 ({args.lineage}) targets: {len(targets)} | Already complete: {len(targets) - len(todo)} | To run: {len(todo)}")
    if not todo:
        write_tsvs(done)
        if not args.no_rebuild:
            rebuild_portal()
        return 0

    ok = 0
    errs = 0
    t_start = time.monotonic()
    for idx, row in enumerate(todo, start=1):
        aid = row["assembly_id"]
        work_dir = qp.TMP_DIR / f"s2_{aid}"
        work_dir.mkdir(parents=True, exist_ok=True)
        rec: dict[str, Any] = {
            "assembly_id": aid,
            "insdc_accession": row["insdc_accession"],
            "species": row["species"],
            "order": row["order"],
            "strain_isolate": row["strain_isolate"],
            "lineage": args.lineage,
            "status": "error",
            "error": "",
        }
        t0 = time.monotonic()
        try:
            gz = qp.ASSEMBLIES_DIR / f"{aid}.fna.gz"
            if not gz.exists():
                gz = qp.ensure_assembly_gz(row, work_dir)
            tmp_fna = work_dir / f"{aid}.fna"
            qp.decompress_gz(gz, tmp_fna)
            res = qp.run_compleasm(tmp_fna, STAGE2_DIR / aid, lineage=args.lineage, threads=args.threads)
            rec.update(res)
            s_val = float(rec["compleasm_S_pct"]) if rec.get("compleasm_S_pct") != "" else 0.0
            d_val = float(rec["compleasm_D_pct"]) if rec.get("compleasm_D_pct") != "" else 0.0
            rec["compleasm_C_pct"] = round(s_val + d_val, 2)
            rec["compleasm_sec"] = round(time.monotonic() - t0, 1)
            rec["status"] = "ok"
            done[aid] = rec
            ok += 1
            print(
                f"[{idx}/{len(todo)}] OK  {row['species']:32s} {row['insdc_accession']:16s} "
                f"{rec['compleasm_summary']}  ({rec['compleasm_sec']:.1f}s)",
                flush=True,
            )
        except Exception as exc:
            rec["error"] = str(exc).replace("\n", " ").replace("\t", " ")[:400]
            errs += 1
            print(f"[{idx}/{len(todo)}] ERR {row['species']:32s} {row['insdc_accession']:16s} {rec['error']}", flush=True)
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

        with STAGE2_JSONL.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(rec, ensure_ascii=False) + "\n")
            handle.flush()
        write_tsvs(done)
        if rec["status"] == "ok" and not args.no_rebuild:
            rebuild_portal()

    elapsed = time.monotonic() - t_start
    print(f"\nStage 2 finished in {elapsed:.1f}s | OK: {ok} | Errors: {errs} | Saved: {STAGE2_DATA_TSV}")
    return 0 if errs == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
