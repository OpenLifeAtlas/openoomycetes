#!/usr/bin/env python3
"""Resumable download, assembly-stats, and compleasm completeness pipeline for OpenOomycetes.

Uses the conda/micromamba environment `oomycete-qc` (compleasm, miniprot, hmmer,
ncbi-datasets-cli, seqkit, pigz). Designed to run cleanly on Apple Silicon (M5, 10 cores, 32 GiB RAM)
with checkpointing to qc/assembly_qc.jsonl and qc/assembly_qc.tsv.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
GENOMES_TSV = ROOT / "data" / "genomes.tsv"
QC_DIR = ROOT / "qc"
ASSEMBLIES_DIR = QC_DIR / "assemblies"
COMPLEASM_DIR = QC_DIR / "compleasm"
MB_DIR = QC_DIR / "mb_downloads"
TMP_DIR = QC_DIR / "tmp"
CHECKPOINT_JSONL = QC_DIR / "assembly_qc.jsonl"
SUMMARY_TSV = QC_DIR / "assembly_qc.tsv"
FAILED_TSV = QC_DIR / "downloads_failed.tsv"

ENV_BIN = Path.home() / "micromamba" / "envs" / "oomycete-qc" / "bin"

TSV_FIELDS = [
    "assembly_id",
    "insdc_accession",
    "species",
    "genus",
    "order",
    "strain_isolate",
    "assembly_source",
    "assembly_level",
    "is_reference",
    "has_annotation",
    "status",
    "fasta_gz",
    "fasta_gz_bytes",
    "total_bp",
    "scaffolds",
    "max_contig_bp",
    "n50",
    "l50",
    "n90",
    "gc_pct",
    "n_count",
    "n_pct",
    "gap_count",
    "lineage",
    "compleasm_S_pct",
    "compleasm_D_pct",
    "compleasm_F_pct",
    "compleasm_I_pct",
    "compleasm_M_pct",
    "compleasm_total_genes",
    "compleasm_summary",
    "download_sec",
    "stats_sec",
    "compleasm_sec",
    "total_sec",
    "error",
]

write_lock = threading.Lock()
zenodo_cache_lock = threading.Lock()
zenodo_cache: dict[str, list[dict[str, Any]]] = {}


def tool_env() -> dict[str, str]:
    env = os.environ.copy()
    if ENV_BIN.exists():
        env["PATH"] = f"{ENV_BIN}:{env.get('PATH', '')}"
    return env


def tool_path(name: str) -> str:
    candidate = ENV_BIN / name
    if candidate.exists():
        return str(candidate)
    found = shutil.which(name)
    if found:
        return found
    raise FileNotFoundError(f"Required tool {name!r} not found in {ENV_BIN} or PATH.")


def load_genomes(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def load_completed(path: Path) -> dict[str, dict[str, Any]]:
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


def append_checkpoint(rec: dict[str, Any]) -> None:
    QC_DIR.mkdir(parents=True, exist_ok=True)
    with write_lock:
        with CHECKPOINT_JSONL.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(rec, ensure_ascii=False) + "\n")
            handle.flush()


def write_summary_tsv(records_by_id: dict[str, dict[str, Any]]) -> None:
    QC_DIR.mkdir(parents=True, exist_ok=True)
    ordered = sorted(
        records_by_id.values(),
        key=lambda r: (0 if str(r.get("is_reference")) == "true" else 1, r.get("order", ""), r.get("species", ""), r.get("insdc_accession", "")),
    )
    with SUMMARY_TSV.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=TSV_FIELDS, delimiter="\t", extrasaction="ignore")
        writer.writeheader()
        for rec in ordered:
            writer.writerow(rec)


def log_failure(row: dict[str, str], stage: str, msg: str) -> None:
    QC_DIR.mkdir(parents=True, exist_ok=True)
    exists = FAILED_TSV.exists()
    with write_lock:
        with FAILED_TSV.open("a", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(
                handle,
                fieldnames=["assembly_id", "insdc_accession", "species", "assembly_source", "assembly_url", "stage", "error"],
                delimiter="\t",
            )
            if not exists:
                writer.writeheader()
            writer.writerow(
                {
                    "assembly_id": row["assembly_id"],
                    "insdc_accession": row["insdc_accession"],
                    "species": row["species"],
                    "assembly_source": row["assembly_source"],
                    "assembly_url": row["assembly_url"],
                    "stage": stage,
                    "error": msg.replace("\n", " ").replace("\t", " ")[:400],
                }
            )


def get_zenodo_files(record_id: str) -> list[dict[str, Any]]:
    with zenodo_cache_lock:
        if record_id in zenodo_cache:
            return zenodo_cache[record_id]
    req = urllib.request.Request(
        f"https://zenodo.org/api/records/{record_id}",
        headers={"User-Agent": "OpenOomycetes/0.1 (genome QC pipeline)"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    files = data.get("files", [])
    with zenodo_cache_lock:
        zenodo_cache[record_id] = files
    return files


def download_url_to_file(url: str, dest: Path, timeout: int = 300) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "OpenOomycetes/0.1"})
    with urllib.request.urlopen(req, timeout=timeout) as resp, dest.open("wb") as out:
        shutil.copyfileobj(resp, out, length=1024 * 1024)


def compress_to_gz(src: Path, dest_gz: Path) -> None:
    pigz = shutil.which("pigz") or (str(ENV_BIN / "pigz") if (ENV_BIN / "pigz").exists() else None)
    tmp_gz = dest_gz.with_suffix(dest_gz.suffix + ".part")
    if pigz:
        with tmp_gz.open("wb") as out:
            subprocess.run([pigz, "-c", "-p", "4", str(src)], stdout=out, check=True, env=tool_env())
    else:
        with src.open("rb") as inp, gzip.open(tmp_gz, "wb", compresslevel=6) as out:
            shutil.copyfileobj(inp, out, length=1024 * 1024)
    tmp_gz.replace(dest_gz)


def decompress_gz(src_gz: Path, dest_fna: Path) -> None:
    pigz = shutil.which("pigz") or (str(ENV_BIN / "pigz") if (ENV_BIN / "pigz").exists() else None)
    if pigz:
        with dest_fna.open("wb") as out:
            subprocess.run([pigz, "-dc", "-p", "4", str(src_gz)], stdout=out, check=True, env=tool_env())
    else:
        with gzip.open(src_gz, "rb") as inp, dest_fna.open("wb") as out:
            shutil.copyfileobj(inp, out, length=1024 * 1024)


def download_insdc_assembly(acc: str, dest_gz: Path, work_dir: Path) -> None:
    """Download a GenBank/ENA GCA_ assembly via NCBI datasets CLI, with ENA FTP fallback."""
    zip_path = work_dir / f"{acc}.zip"
    datasets = tool_path("datasets")
    cmd = [datasets, "download", "genome", "accession", acc, "--include", "genome", "--no-progressbar", "--filename", str(zip_path)]
    proc = subprocess.run(cmd, capture_output=True, text=True, env=tool_env(), timeout=600)
    if proc.returncode == 0 and zip_path.exists() and zip_path.stat().st_size > 1000:
        fna_tmp = work_dir / f"{acc}.fna"
        with zipfile.ZipFile(zip_path) as zf:
            fnas = [name for name in zf.namelist() if name.endswith(("_genomic.fna", ".fna", ".fa"))]
            if not fnas:
                raise RuntimeError(f"No FASTA file inside datasets zip for {acc}: {zf.namelist()[:10]}")
            with zf.open(fnas[0]) as src, fna_tmp.open("wb") as dst:
                shutil.copyfileobj(src, dst, length=1024 * 1024)
        compress_to_gz(fna_tmp, dest_gz)
        return

    # Fallback: ENA Portal FASTA download URL if available
    err_detail = (proc.stderr or proc.stdout or "").strip()[:240]
    ena_url = f"https://www.ebi.ac.uk/ena/browser/api/fasta/{acc}?download=true&gzip=true"
    try:
        tmp_gz = dest_gz.with_suffix(dest_gz.suffix + ".part")
        download_url_to_file(ena_url, tmp_gz, timeout=300)
        if tmp_gz.stat().st_size < 1000:
            tmp_gz.unlink(missing_ok=True)
            raise RuntimeError(f"ENA returned tiny response for {acc}")
        tmp_gz.replace(dest_gz)
        return
    except Exception as ena_exc:
        raise RuntimeError(f"datasets failed ({err_detail}); ENA fallback failed ({ena_exc})") from ena_exc


def download_zenodo_assembly(row: dict[str, str], dest_gz: Path, work_dir: Path) -> None:
    m = re.search(r"zenodo\.org/records/(\d+)", row["assembly_url"])
    if not m:
        raise RuntimeError(f"Cannot parse Zenodo record ID from {row['assembly_url']}")
    files = get_zenodo_files(m.group(1))
    acc = row["insdc_accession"]
    isolate = row["strain_isolate"].split("/")[0].strip()

    # Exact match first, then prefix/isolate match on FASTA files.
    target = None
    for f in files:
        key = f.get("key", "")
        if key == acc or key.startswith(acc):
            target = f
            break
    if target is None:
        fasta_files = [f for f in files if re.search(r"\.(fa|fna|fasta)(\.gz)?$", f.get("key", ""), re.I)]
        for f in fasta_files:
            key = f.get("key", "")
            if acc.lower() in key.lower() or (isolate and re.search(rf"(^|[^a-z0-9]){re.escape(isolate)}([^a-z0-9]|$)", key, re.I)):
                target = f
                break
    if target is None:
        raise RuntimeError(f"No matching Zenodo file for {acc} / {isolate} in record {m.group(1)}")

    dl_url = target["links"]["self"]
    key = target["key"]
    tmp_path = work_dir / key
    download_url_to_file(dl_url, tmp_path, timeout=600)
    if key.endswith(".gz"):
        tmp_path.replace(dest_gz)
    else:
        compress_to_gz(tmp_path, dest_gz)


def ensure_assembly_gz(row: dict[str, str], work_dir: Path) -> Path:
    dest_gz = ASSEMBLIES_DIR / f"{row['assembly_id']}.fna.gz"
    if dest_gz.exists() and dest_gz.stat().st_size > 1000:
        return dest_gz

    ASSEMBLIES_DIR.mkdir(parents=True, exist_ok=True)
    src = row["assembly_source"]
    acc = row["insdc_accession"]
    if src in {"GB", "ENA"}:
        download_insdc_assembly(acc, dest_gz, work_dir)
    elif src in {"PE", "CT", "CP"}:
        download_zenodo_assembly(row, dest_gz, work_dir)
    else:
        raise RuntimeError(f"Source {src} ({row['assembly_source_label']}) requires manual/custom resolver: {row['assembly_url']}")
    return dest_gz


def compute_assembly_stats(fna_path: Path) -> dict[str, Any]:
    lengths: list[int] = []
    gc = 0
    n_count = 0
    gap_count = 0
    cur_len = 0
    in_n = False

    with fna_path.open("rb") as handle:
        for raw in handle:
            if raw.startswith(b">"):
                if cur_len > 0:
                    lengths.append(cur_len)
                cur_len = 0
                in_n = False
                continue
            line = raw.strip().upper()
            if not line:
                continue
            cur_len += len(line)
            gc += line.count(b"G") + line.count(b"C")
            line_n = line.count(b"N")
            n_count += line_n
            if line_n:
                # Count contiguous N-runs (gaps)
                for seg in re.finditer(rb"N+", line):
                    if seg.start() == 0 and in_n:
                        continue
                    gap_count += 1
                in_n = line.endswith(b"N")
            else:
                in_n = False
    if cur_len > 0:
        lengths.append(cur_len)

    if not lengths:
        raise RuntimeError(f"Empty FASTA: {fna_path}")

    lengths.sort(reverse=True)
    total_bp = sum(lengths)
    half = total_bp * 0.5
    ninety = total_bp * 0.9
    acc = 0
    n50 = lengths[-1]
    l50 = len(lengths)
    n90 = lengths[-1]
    got_50 = False
    for idx, length in enumerate(lengths, start=1):
        acc += length
        if not got_50 and acc >= half:
            n50 = length
            l50 = idx
            got_50 = True
        if acc >= ninety:
            n90 = length
            break

    acgt = total_bp - n_count
    gc_pct = (100.0 * gc / acgt) if acgt > 0 else 0.0
    n_pct = (100.0 * n_count / total_bp) if total_bp > 0 else 0.0

    return {
        "total_bp": total_bp,
        "scaffolds": len(lengths),
        "max_contig_bp": lengths[0],
        "n50": n50,
        "l50": l50,
        "n90": n90,
        "gc_pct": round(gc_pct, 2),
        "n_count": n_count,
        "n_pct": round(n_pct, 3),
        "gap_count": gap_count,
    }


def parse_compleasm_summary(summary_path: Path) -> dict[str, Any]:
    text = summary_path.read_text(encoding="utf-8")
    vals: dict[str, Any] = {
        "compleasm_S_pct": "",
        "compleasm_D_pct": "",
        "compleasm_F_pct": "",
        "compleasm_I_pct": "",
        "compleasm_M_pct": "",
        "compleasm_total_genes": "",
        "compleasm_summary": "",
    }
    for line in text.splitlines():
        line = line.strip()
        m = re.match(r"^([SDFIM]):\s*([\d.]+)%\s*,\s*(\d+)", line)
        if m:
            vals[f"compleasm_{m.group(1)}_pct"] = float(m.group(2))
        elif line.startswith("N:"):
            nm = re.match(r"^N:\s*(\d+)", line)
            if nm:
                vals["compleasm_total_genes"] = int(nm.group(1))
    summary_parts = []
    for k in ("S", "D", "F", "I", "M"):
        v = vals[f"compleasm_{k}_pct"]
        if v != "":
            summary_parts.append(f"{k}:{v:.2f}%")
    if vals["compleasm_total_genes"] != "":
        summary_parts.append(f"n:{vals['compleasm_total_genes']}")
    vals["compleasm_summary"] = " ".join(summary_parts)
    return vals


def run_compleasm(fna_path: Path, out_dir: Path, lineage: str, threads: int, keep_tmp_gff: bool = False) -> dict[str, Any]:
    py_bin = str(ENV_BIN / "python") if (ENV_BIN / "python").exists() else sys.executable
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    odb_match = re.search(r"(odb\d+)$", lineage)
    odb = odb_match.group(1) if odb_match else "odb12"
    # Invoke compleasm offline against the pre-cached S3 lineage & file_versions.tsv
    # so unavailable busco-data.ezlab.org hosts cannot stall every genome.
    wrapper = (
        "import os, sys, urllib.request, urllib.error, compleasm\n"
        "_orig = urllib.request.urlretrieve\n"
        "def _fast_retrieve(url, filename=None, *a, **kw):\n"
        "    if 'busco-data.ezlab.org' in str(url):\n"
        "        raise urllib.error.URLError('Using cached local lineage metadata')\n"
        "    return _orig(url, filename, *a, **kw)\n"
        "urllib.request.urlretrieve = _fast_retrieve\n"
        "_orig_dl = compleasm.Downloader.download_lineage\n"
        "def _skip_default_dl(self, lineage, odb):\n"
        "    full = f\"{lineage.strip().split('_')[0]}_{odb}\"\n"
        "    if full == 'eukaryota_' + odb and not os.path.exists(os.path.join(self.download_dir, full + '.done')):\n"
        "        return\n"
        "    return _orig_dl(self, lineage, odb)\n"
        "compleasm.Downloader.download_lineage = _skip_default_dl\n"
        "compleasm.main()\n"
    )
    cmd = [
        py_bin,
        "-c", wrapper,
        "run",
        "-a", str(fna_path),
        "-o", str(out_dir),
        "-l", lineage,
        "--odb", odb,
        "-L", str(MB_DIR),
        "-t", str(threads),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, env=tool_env(), timeout=1800)
    if proc.returncode != 0:
        raise RuntimeError(f"compleasm failed ({proc.returncode}): {(proc.stderr or proc.stdout).strip()[-400:]}")
    summary = out_dir / "summary.txt"
    if not summary.exists():
        raise RuntimeError(f"compleasm did not produce {summary}")
    parsed = parse_compleasm_summary(summary)

    # Remove bulky intermediate alignment/index files unless requested.
    if not keep_tmp_gff:
        for child in out_dir.rglob("*"):
            if child.is_file() and child.name in {"miniprot_output.gff", "translated_protein.fasta", "gene_marker.fasta"}:
                child.unlink(missing_ok=True)
            elif child.is_file() and child.suffix in {".mpi", ".gff"} and child.name != "full_table.tsv":
                child.unlink(missing_ok=True)
    return parsed


def process_one(
    row: dict[str, str],
    lineage: str,
    threads: int,
    delete_fna_after: bool = False,
) -> dict[str, Any]:
    t0 = time.monotonic()
    aid = row["assembly_id"]
    work_dir = TMP_DIR / aid
    work_dir.mkdir(parents=True, exist_ok=True)

    rec: dict[str, Any] = {
        "assembly_id": aid,
        "insdc_accession": row["insdc_accession"],
        "species": row["species"],
        "genus": row["genus"],
        "order": row["order"],
        "strain_isolate": row["strain_isolate"],
        "assembly_source": row["assembly_source"],
        "assembly_level": row["assembly_level"],
        "is_reference": row["is_reference"],
        "has_annotation": row["has_annotation"],
        "lineage": lineage,
        "status": "error",
        "error": "",
    }
    try:
        td0 = time.monotonic()
        fna_gz = ensure_assembly_gz(row, work_dir)
        rec["download_sec"] = round(time.monotonic() - td0, 2)
        rec["fasta_gz"] = str(fna_gz.relative_to(ROOT))
        rec["fasta_gz_bytes"] = fna_gz.stat().st_size

        tmp_fna = work_dir / f"{aid}.fna"
        decompress_gz(fna_gz, tmp_fna)

        ts0 = time.monotonic()
        rec.update(compute_assembly_stats(tmp_fna))
        rec["stats_sec"] = round(time.monotonic() - ts0, 2)

        tc0 = time.monotonic()
        out_dir = COMPLEASM_DIR / aid
        rec.update(run_compleasm(tmp_fna, out_dir, lineage=lineage, threads=threads))
        rec["compleasm_sec"] = round(time.monotonic() - tc0, 2)

        rec["status"] = "ok"
        if delete_fna_after:
            fna_gz.unlink(missing_ok=True)
            rec["fasta_gz"] = ""
    except Exception as exc:
        rec["error"] = str(exc).replace("\n", " ").replace("\t", " ")[:400]
        log_failure(row, "pipeline", rec["error"])
    finally:
        rec["total_sec"] = round(time.monotonic() - t0, 2)
        shutil.rmtree(work_dir, ignore_errors=True)

    append_checkpoint(rec)
    return rec


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lineage", default="stramenopiles_odb10", help="compleasm lineage (e.g., stramenopiles_odb12 or stramenopiles_odb10)")
    parser.add_argument("--threads", type=int, default=8, help="Threads per compleasm worker")
    parser.add_argument("--workers", type=int, default=1, help="Concurrent genome workers")
    parser.add_argument("--ref-only", action="store_true", help="Run only the 8 RefOomyceteGenomes")
    parser.add_argument("--accessions", nargs="*", help="Optional explicit accession allowlist")
    parser.add_argument("--limit", type=int, default=0, help="Optional cap on number of genomes to process")
    parser.add_argument("--skip-external", action="store_true", help="Skip non-INSDC/non-Zenodo sources")
    parser.add_argument("--delete-fna-after", action="store_true", help="Remove .fna.gz after computing stats and compleasm")
    args = parser.parse_args()

    rows = load_genomes(GENOMES_TSV)
    if args.ref_only:
        rows = [r for r in rows if r["is_reference"] == "true"]
    if args.accessions:
        allow = set(args.accessions)
        rows = [r for r in rows if r["insdc_accession"] in allow]
    if args.skip_external:
        rows = [r for r in rows if r["assembly_source"] in {"GB", "ENA", "PE", "CT", "CP"}]

    MB_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    COMPLEASM_DIR.mkdir(parents=True, exist_ok=True)

    completed = load_completed(CHECKPOINT_JSONL)
    todo = [r for r in rows if r["assembly_id"] not in completed]
    if args.limit > 0:
        todo = todo[: args.limit]

    print(f"Target rows: {len(rows)} | Already complete: {len(rows) - len([r for r in rows if r['assembly_id'] not in completed])} | To run now: {len(todo)}")
    if not todo:
        write_summary_tsv(completed)
        print(f"Nothing to run. Summary written to {SUMMARY_TSV}")
        return 0

    t_start = time.monotonic()
    ok_count = 0
    err_count = 0

    if args.workers <= 1:
        for idx, row in enumerate(todo, start=1):
            rec = process_one(row, lineage=args.lineage, threads=args.threads, delete_fna_after=args.delete_fna_after)
            if rec["status"] == "ok":
                ok_count += 1
                completed[rec["assembly_id"]] = rec
                print(
                    f"[{idx}/{len(todo)}] OK  {rec['species']:32s} {rec['insdc_accession']:18s} "
                    f"{rec['total_bp']/1e6:6.1f} Mb  N50={rec['n50']/1e3:7.1f} kb  "
                    f"{rec['compleasm_summary']}  ({rec['total_sec']:.1f}s: dl {rec['download_sec']:.1f}s, c {rec['compleasm_sec']:.1f}s)",
                    flush=True,
                )
            else:
                err_count += 1
                print(f"[{idx}/{len(todo)}] ERR {rec['species']:32s} {rec['insdc_accession']:18s} {rec['error']}", flush=True)
            write_summary_tsv(completed)
    else:
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {
                pool.submit(process_one, row, args.lineage, args.threads, args.delete_fna_after): row
                for row in todo
            }
            for idx, fut in enumerate(as_completed(futs), start=1):
                rec = fut.result()
                if rec["status"] == "ok":
                    ok_count += 1
                    completed[rec["assembly_id"]] = rec
                    print(
                        f"[{idx}/{len(todo)}] OK  {rec['species']:32s} {rec['insdc_accession']:18s} "
                        f"{rec['total_bp']/1e6:6.1f} Mb  N50={rec['n50']/1e3:7.1f} kb  "
                        f"{rec['compleasm_summary']}  ({rec['total_sec']:.1f}s: dl {rec['download_sec']:.1f}s, c {rec['compleasm_sec']:.1f}s)",
                        flush=True,
                    )
                else:
                    err_count += 1
                    print(f"[{idx}/{len(todo)}] ERR {rec['species']:32s} {rec['insdc_accession']:18s} {rec['error']}", flush=True)
                write_summary_tsv(completed)

    elapsed = time.monotonic() - t_start
    print(f"\nDone in {elapsed:.1f}s | OK: {ok_count} | Errors: {err_count} | Summary: {SUMMARY_TSV}")
    return 0 if err_count == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
