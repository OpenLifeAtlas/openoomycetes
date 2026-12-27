#!/usr/bin/env python3
"""Download official NCBI RefSeq Oomycota (taxon 4762) gene, transcript, CDS, and
protein files from NCBI RefSeq FTP with MD5 verification and resumability.

Saves raw downloads under data/refseq_raw/ (gitignored) and writes a metadata
index at data/refseq_raw/metadata.json.

Standard-library only (Python 3.9+).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
GENOMES_TSV = DATA_DIR / "genomes.tsv"
RAW_DIR = DATA_DIR / "refseq_raw"
USER_AGENT = "OpenOomycetes/0.2 (https://github.com/OpenLifeAtlas/openoomycetes)"

DATASETS_API_URL = (
    "https://api.ncbi.nlm.nih.gov/datasets/v2/genome/taxon/4762/dataset_report"
    "?filters.reference_only=false&filters.assembly_source=refseq&page_size=100"
)
FTP_BASE = "https://ftp.ncbi.nlm.nih.gov/genomes/all"

REQUIRED_SUFFIXES = (
    "_assembly_report.txt",
    "_feature_count.txt",
    "_feature_table.txt.gz",
    "_genomic.gff.gz",
    "_protein.faa.gz",
    "_cds_from_genomic.fna.gz",
    "_rna.fna.gz",
)
OPTIONAL_SUFFIXES = (
    "_gene_ontology.gaf.gz",
)

print_lock = threading.Lock()


def log(msg: str) -> None:
    with print_lock:
        print(msg, flush=True)


def http_get_text(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def md5_file(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def download_with_md5(url: str, dest: Path, expected_md5: str | None, retries: int = 3) -> int:
    if dest.exists() and dest.stat().st_size > 0:
        if expected_md5 is None or md5_file(dest) == expected_md5:
            return dest.stat().st_size

    tmp = dest.with_suffix(dest.suffix + ".part")
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=300) as resp, tmp.open("wb") as out:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
            if expected_md5 is not None:
                actual = md5_file(tmp)
                if actual != expected_md5:
                    raise ValueError(f"MD5 mismatch for {dest.name}: expected {expected_md5}, got {actual}")
            tmp.replace(dest)
            return dest.stat().st_size
        except Exception as exc:
            last_err = exc
            tmp.unlink(missing_ok=True)
            if attempt < retries:
                time.sleep(2.0 * attempt)
    raise RuntimeError(f"Failed downloading {url}: {last_err}")


def ftp_parent_url(acc: str) -> str:
    # e.g. GCF_004359215.1 -> GCF/004/359/215
    m = re.match(r"^(GCF)_(\d{3})(\d{3})(\d{3})\.\d+$", acc)
    if not m:
        raise ValueError(f"Unexpected RefSeq accession format: {acc}")
    return f"{FTP_BASE}/{m.group(1)}/{m.group(2)}/{m.group(3)}/{m.group(4)}"


def resolve_ftp_folder(acc: str, asm_name: str | None) -> tuple[str, str]:
    parent = ftp_parent_url(acc)
    html = http_get_text(parent + "/", timeout=30)
    dirs = sorted(set(re.findall(rf"({re.escape(acc)}_[^\"/<>]+)", html)))
    if not dirs:
        raise RuntimeError(f"No FTP directory found for {acc} under {parent}/")
    folder = dirs[0]
    if asm_name:
        expected = f"{acc}_{asm_name}".replace(" ", "_")
        for d in dirs:
            if d == expected:
                folder = d
                break
    return f"{parent}/{folder}", folder


def parse_md5checksums(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) == 2:
            digest, fname = parts[0], parts[1].lstrip("./")
            out[fname] = digest
    return out


def fetch_refseq_reports() -> list[dict[str, Any]]:
    raw = http_get_text(DATASETS_API_URL, timeout=60)
    data = json.loads(raw)
    reports = data.get("reports", [])
    total = data.get("total_count", len(reports))
    if len(reports) < total:
        raise RuntimeError(f"API returned {len(reports)} of {total} reports; increase page_size or paginate.")
    return reports


def load_genomes_index() -> dict[str, dict[str, str]]:
    with GENOMES_TSV.open("r", encoding="utf-8", newline="") as handle:
        return {row["insdc_accession"]: row for row in csv.DictReader(handle, delimiter="\t")}


def process_assembly(report: dict[str, Any], genomes_by_acc: dict[str, dict[str, str]]) -> dict[str, Any]:
    acc = report["accession"]
    asm_info = report.get("assembly_info", {})
    org = report.get("organism", {})
    ann_info = report.get("annotation_info", {})
    asm_name = asm_info.get("assembly_name")
    paired = report.get("paired_accession")

    folder_url, folder_name = resolve_ftp_folder(acc, asm_name)
    out_dir = RAW_DIR / acc
    out_dir.mkdir(parents=True, exist_ok=True)

    md5_text = http_get_text(f"{folder_url}/md5checksums.txt", timeout=30)
    (out_dir / "md5checksums.txt").write_text(md5_text, encoding="utf-8")
    md5s = parse_md5checksums(md5_text)

    files_downloaded: dict[str, dict[str, Any]] = {}
    missing_required: list[str] = []

    for suffix in REQUIRED_SUFFIXES + OPTIONAL_SUFFIXES:
        target_name = f"{folder_name}{suffix}"
        if target_name not in md5s:
            if suffix in REQUIRED_SUFFIXES:
                missing_required.append(target_name)
            continue
        dest = out_dir / target_name
        size = download_with_md5(f"{folder_url}/{target_name}", dest, md5s[target_name])
        files_downloaded[suffix.lstrip("_")] = {
            "filename": target_name,
            "bytes": size,
            "md5": md5s[target_name],
            "url": f"{folder_url}/{target_name}",
        }

    # Note GCA version match in genomes.tsv (exact or base accession match for e.g. GCA_020800215.1 -> .3)
    matched_row = genomes_by_acc.get(paired or "")
    matched_note = "exact" if matched_row else ""
    if not matched_row and paired:
        base = paired.split(".")[0]
        for gca, row in genomes_by_acc.items():
            if gca.startswith(base + "."):
                matched_row = row
                matched_note = f"version_diff ({paired} -> {gca})"
                break

    total_bytes = sum(v["bytes"] for v in files_downloaded.values())
    log(
        f"  OK {acc} ({org.get('organism_name')}) -> {len(files_downloaded)} files, "
        f"{total_bytes / (1024 * 1024):.1f} MiB"
        + (f" [missing: {', '.join(missing_required)}]" if missing_required else "")
    )

    return {
        "refseq_accession": acc,
        "paired_genbank_accession": paired,
        "matched_genomes_tsv_accession": matched_row["insdc_accession"] if matched_row else None,
        "matched_genomes_tsv_id": matched_row["assembly_id"] if matched_row else None,
        "matched_genomes_tsv_note": matched_note,
        "ftp_folder_name": folder_name,
        "ftp_url": folder_url,
        "organism_name": org.get("organism_name"),
        "tax_id": org.get("tax_id"),
        "infraspecific_names": org.get("infraspecific_names") or {},
        "assembly_name": asm_name,
        "assembly_level": asm_info.get("assembly_level"),
        "refseq_category": asm_info.get("refseq_category"),
        "release_date": asm_info.get("release_date"),
        "bioproject": asm_info.get("bioproject_accession"),
        "biosample": (asm_info.get("biosample") or {}).get("accession"),
        "total_sequence_length": report.get("assembly_stats", {}).get("total_sequence_length"),
        "scaffold_n50": report.get("assembly_stats", {}).get("scaffold_n50"),
        "annotation_name": ann_info.get("name"),
        "annotation_provider": ann_info.get("provider"),
        "annotation_release_date": ann_info.get("release_date"),
        "annotation_report_url": ann_info.get("report_url"),
        "annotation_gene_counts": (ann_info.get("stats") or {}).get("gene_counts") or {},
        "files": files_downloaded,
        "missing_required": missing_required,
        "downloaded_bytes": total_bytes,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=4, help="Parallel assembly download workers (default: 4)")
    parser.add_argument("--accessions", nargs="*", help="Optional subset of GCF_ accessions")
    args = parser.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    log("Querying NCBI Datasets API v2 for Oomycota (taxon 4762) RefSeq assemblies...")
    reports = fetch_refseq_reports()
    if args.accessions:
        allow = set(args.accessions)
        reports = [r for r in reports if r["accession"] in allow]
    log(f"Found {len(reports)} RefSeq assembly reports. Downloading via NCBI RefSeq FTP (workers={args.workers})...")

    genomes_by_acc = load_genomes_index()
    results: list[dict[str, Any]] = []
    errors: list[tuple[str, str]] = []

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {pool.submit(process_assembly, r, genomes_by_acc): r["accession"] for r in reports}
        for fut in as_completed(futs):
            acc = futs[fut]
            try:
                results.append(fut.result())
            except Exception as exc:
                log(f"  ERR {acc}: {exc}")
                errors.append((acc, str(exc)))

    results.sort(key=lambda item: (item.get("organism_name") or "", item["refseq_accession"]))
    meta_path = RAW_DIR / "metadata.json"
    meta = {
        "source": "NCBI RefSeq FTP via NCBI Datasets API v2",
        "taxon": {"name": "Oomycota", "ncbi_taxid": 4762},
        "downloaded_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "assembly_count": len(results),
        "total_bytes": sum(r["downloaded_bytes"] for r in results),
        "assemblies": results,
        "errors": [{"accession": a, "error": e} for a, e in errors],
    }
    meta_path.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    total_mib = meta["total_bytes"] / (1024 * 1024)
    log(f"\nDone: {len(results)} assemblies downloaded ({total_mib:.1f} MiB total). Metadata: {meta_path}")
    if errors:
        log(f"Errors: {len(errors)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
