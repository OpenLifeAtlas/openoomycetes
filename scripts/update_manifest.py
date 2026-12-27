#!/usr/bin/env python3
"""Recompute OpenOomycetes pillar and summary counts from data/ and sync manifest.json.

Standard-library only (Python 3.9+ / 3.10+). Preserves OpenLifeAtlas Manifest Schema v1.0.0
compatibility alongside OpenOomycetes Tier 1 metadata fields and Stage 1 / Stage 2 QC metrics.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
MANIFEST_PATH = ROOT / "manifest.json"


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def load_tsv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def count_orders(node: dict[str, Any]) -> int:
    total = 1 if node.get("rank") == "order" else 0
    for child in node.get("children", []):
        total += count_orders(child)
    return total


def count_genera(node: dict[str, Any]) -> int:
    total = 1 if node.get("rank") == "genus" else 0
    for child in node.get("children", []):
        total += count_genera(child)
    return total


def compute_counts(data_dir: Path) -> dict[str, Any]:
    clades_doc = load_json(data_dir / "clades.json")
    genomes = load_tsv(data_dir / "genomes.tsv")
    ref_genomes = load_json(data_dir / "ref_genomes.json")
    literature = load_json(data_dir / "literature.json")
    qc1 = load_tsv(data_dir / "assembly_qc_stage1.tsv")
    qc2 = load_tsv(data_dir / "assembly_qc_stage2.tsv")
    refseq_path = data_dir / "refseq_catalog.json"
    refseq_catalog = load_json(refseq_path) if refseq_path.exists() else None
    rt = (refseq_catalog or {}).get("totals", {})

    species_names = {row.get("species", "").strip() for row in genomes if row.get("species", "").strip()}
    genera_names = {row.get("genus", "").strip() for row in genomes if row.get("genus", "").strip()}
    insdc_assemblies = sum(1 for row in genomes if row.get("assembly_source", "") in {"GB", "ENA"})
    external_assemblies = len(genomes) - insdc_assemblies
    annotated_assemblies = sum(1 for row in genomes if (row.get("has_annotation") or "").lower() == "true")

    tier_counts = Counter(r.get("triage_tier", "") for r in qc1 if r.get("triage_tier"))

    lit_updates = sum(len(item.get("updates_and_errata", [])) for item in literature)
    lit_verified = sum(1 for item in literature if item.get("curation_status") == "human_verified")
    lit_ai = sum(1 for item in literature if item.get("curation_status") == "ai_extracted")

    ref_species = {rec.get("species", "").strip() for rec in ref_genomes if rec.get("species", "").strip()}
    ref_verified = sum(1 for rec in ref_genomes if rec.get("curation_status") == "human_verified")

    clade_orders = count_orders(clades_doc["root"])
    clade_genera = count_genera(clades_doc["root"])

    return {
        "pillars": {
            "literature_index": {
                "id": "OomyceteGenomeIndex",
                "name": "Living Literature Index",
                "count": len(literature),
                "updates_or_errata_count": lit_updates,
                "human_verified_count": lit_verified,
                "ai_extracted_count": lit_ai,
            },
            "reference_core": {
                "id": "RefOomyceteGenomes",
                "name": "Validated Reference Core",
                "count": len(ref_genomes),
                "species_count": len(ref_species),
                "assembly_count": len(genomes),
                "insdc_assembly_count": insdc_assemblies,
                "external_assembly_count": external_assemblies,
                "annotated_assembly_count": annotated_assemblies,
                "qc_stage1_scored": len(qc1),
                "qc_stage2_scored": len(qc2),
                "human_verified_count": ref_verified,
            },
        },
        "counts": {
            "species": len(species_names),
            "genera": len(genera_names),
            "assemblies": len(genomes),
            "insdc_assemblies": insdc_assemblies,
            "external_repository_assemblies": external_assemblies,
            "annotated_assemblies": annotated_assemblies,
            "qc_stage1_scored": len(qc1),
            "qc_tier_a": tier_counts.get("A_high_quality", 0),
            "qc_tier_b": tier_counts.get("B_usable_draft", 0),
            "qc_tier_c": tier_counts.get("C_high_dup", 0),
            "qc_tier_d": tier_counts.get("D_incomplete", 0),
            "qc_stage2_scored": len(qc2),
            "reference_genomes": len(ref_genomes),
            "literature_papers": len(literature),
            "clade_orders": clade_orders,
            "clade_genera": clade_genera,
            "refseq_assemblies": rt.get("assemblies", 0),
            "refseq_genes": rt.get("genes", 0),
            "refseq_proteins": rt.get("proteins", 0),
            "refseq_genes_with_go": rt.get("genes_with_go", 0),
        },
        "refseq": {
            "source": (refseq_catalog or {}).get("source", "NCBI RefSeq FTP (taxon 4762, Oomycota)"),
            "assemblies": rt.get("assemblies", 0),
            "species": rt.get("species", 0),
            "genes": rt.get("genes", 0),
            "protein_coding_genes": rt.get("protein_coding_genes", 0),
            "proteins": rt.get("proteins", 0),
            "isoforms_extra": rt.get("isoforms_extra", 0),
            "named_proteins": rt.get("named_proteins", 0),
            "effector_annotated_proteins": rt.get("effector_annotated_proteins", 0),
            "genes_with_go": rt.get("genes_with_go", 0),
            "go_term_assignments": rt.get("go_term_assignments", 0),
            "biotypes": rt.get("biotypes", {}),
            "checksum_spec": (refseq_catalog or {}).get("checksum_spec", ""),
        },
        "qc": {
            "stage1_lineage": "stramenopiles_odb10",
            "stage1_buscos": 100,
            "stage1_tool": "compleasm 0.2.10",
            "stage1_scored": len(qc1),
            "stage1_pending": max(0, len(genomes) - len(qc1)),
            "stage1_tiers": {
                "A_high_quality": tier_counts.get("A_high_quality", 0),
                "B_usable_draft": tier_counts.get("B_usable_draft", 0),
                "C_high_dup": tier_counts.get("C_high_dup", 0),
                "D_incomplete": tier_counts.get("D_incomplete", 0),
            },
            "stage2_lineage": "oomycota_odb12",
            "stage2_buscos": 3463,
            "stage2_scored": len(qc2),
        },
    }


def validate_manifest_core(manifest: dict[str, Any]) -> None:
    """Validate key OpenLifeAtlas Manifest Schema v1.0.0 constraints using stdlib."""
    required = ("schema_version", "atlas_id", "title", "taxonomy", "identifiers_supported")
    missing = [key for key in required if key not in manifest]
    if missing:
        raise ValueError(f"manifest.json missing required schema keys: {missing}")

    tax = manifest["taxonomy"]
    allowed_tax_keys = {"supergroup", "clade_name", "wikidata_qid", "ncbi_taxid", "lineage_path"}
    extra_tax = set(tax.keys()) - allowed_tax_keys
    if extra_tax:
        raise ValueError(f"manifest.taxonomy contains disallowed extra keys: {sorted(extra_tax)}")
    if not tax.get("supergroup") or not tax.get("clade_name"):
        raise ValueError("manifest.taxonomy requires non-empty supergroup and clade_name")
    if "ncbi_taxid" in tax and (type(tax["ncbi_taxid"]) is not int or tax["ncbi_taxid"] < 1):
        raise ValueError(f"manifest.taxonomy.ncbi_taxid must be a positive integer, got {tax['ncbi_taxid']!r}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify manifest.json counts match data/ without modifying the file.",
    )
    args = parser.parse_args()

    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"Missing {MANIFEST_PATH}")

    manifest = load_json(MANIFEST_PATH)
    validate_manifest_core(manifest)
    computed = compute_counts(DATA_DIR)

    if args.check:
        if (
            manifest.get("pillars") != computed["pillars"]
            or manifest.get("counts") != computed["counts"]
            or manifest.get("qc") != computed["qc"]
            or manifest.get("refseq") != computed["refseq"]
        ):
            print("ERROR: manifest.json counts are out of sync with data/. Run: python3 scripts/update_manifest.py", file=sys.stderr)
            return 1
        print("Manifest check OK: counts match data/.")
        return 0

    now = datetime.now(timezone.utc)
    manifest["pillars"] = computed["pillars"]
    manifest["counts"] = computed["counts"]
    manifest["qc"] = computed["qc"]
    manifest["refseq"] = computed["refseq"]
    manifest["updated_at"] = now.strftime("%Y-%m-%d")

    release = manifest.setdefault("release", {})
    release.setdefault("version", manifest.get("version", "2026.12"))
    release["updated_at"] = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    release.setdefault("license_data", "CC-BY-4.0")
    release.setdefault("license_code", "MIT")

    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    c = computed["counts"]
    print(
        "Updated manifest.json: "
        f"{c['species']} species, {c['genera']} genera, {c['assemblies']} assemblies "
        f"({c['qc_stage1_scored']} Stage 1 QC [A:{c['qc_tier_a']} B:{c['qc_tier_b']} C:{c['qc_tier_c']} D:{c['qc_tier_d']}], "
        f"{c['qc_stage2_scored']} Stage 2 oomycota_odb12), "
        f"{c['refseq_assemblies']} RefSeq ({c['refseq_genes']:,} genes, {c['refseq_proteins']:,} proteins), "
        f"{c['reference_genomes']} ref, {c['literature_papers']} lit, {c['clade_orders']} orders."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
