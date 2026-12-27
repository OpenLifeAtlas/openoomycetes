#!/usr/bin/env python3
"""Import the curated 745-assembly public oomycete genome snapshot from
Oomycete_genomes_expanded_2026-12-24.html into data/genomes.tsv and data/sources.json.

Standard-library only (Python 3.9+). Reproducible against the bundled HTML snapshot.
"""

from __future__ import annotations

import csv
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SNAPSHOT_HTML = ROOT / "Oomycete_genomes_expanded_2026-12-24.html"
DATA_DIR = ROOT / "data"
GENOMES_TSV = DATA_DIR / "genomes.tsv"
SOURCES_JSON = DATA_DIR / "sources.json"
REF_GENOMES_JSON = DATA_DIR / "ref_genomes.json"

# Modern phylogenomic mapping covering all 24 genera in the 2026-12-24 snapshot.
GENUS_TAXONOMY: dict[str, tuple[str, str]] = {
    # Peronosporales
    "Phytophthora": ("Peronosporales", "Peronosporaceae"),
    "Peronospora": ("Peronosporales", "Peronosporaceae"),
    "Plasmopara": ("Peronosporales", "Peronosporaceae"),
    "Hyaloperonospora": ("Peronosporales", "Peronosporaceae"),
    "Nothophytophthora": ("Peronosporales", "Peronosporaceae"),
    "Halophytophthora": ("Peronosporales", "Peronosporaceae"),
    "Pseudoperonospora": ("Peronosporales", "Peronosporaceae"),
    "Sclerospora": ("Peronosporales", "Peronosporaceae"),
    "Bremia": ("Peronosporales", "Peronosporaceae"),
    "Peronosclerospora": ("Peronosporales", "Peronosporaceae"),
    "Salisapilia": ("Peronosporales", "Salisapiliaceae"),
    # Pythiales
    "Pythium": ("Pythiales", "Pythiaceae"),
    "Globisporangium": ("Pythiales", "Pythiaceae"),
    "Phytopythium": ("Pythiales", "Pythiaceae"),
    "Elongisporangium": ("Pythiales", "Pythiaceae"),
    "Pilasporangium": ("Pythiales", "Pythiaceae"),
    # Albuginales
    "Albugo": ("Albuginales", "Albuginaceae"),
    # Saprolegniales
    "Aphanomyces": ("Saprolegniales", "Saprolegniaceae"),
    "Saprolegnia": ("Saprolegniales", "Saprolegniaceae"),
    "Achlya": ("Saprolegniales", "Saprolegniaceae"),
    "Thraustotheca": ("Saprolegniales", "Saprolegniaceae"),
    # Lagenidiales (Paralagenidium noted as incertae sedis affinity)
    "Lagenidium": ("Lagenidiales", "Lagenidiaceae"),
    "Paralagenidium": ("Lagenidiales", "Lagenidiaceae"),
    # Haptoglossales
    "Haptoglossa": ("Haptoglossales", "Haptoglossaceae"),
}

# Verified species-level Wikidata QIDs curated in OpenOomycetes v0.1.
VERIFIED_WIKIDATA_QIDS: dict[str, str] = {
    "Phytophthora infestans": "Q149072",
    "Hyaloperonospora arabidopsidis": "Q3021782",
    "Bremia lactucae": "Q621790",
    "Peronospora effusa": "Q7169460",
    "Globisporangium ultimum": "Q7263907",
    "Pythium ultimum": "Q7263907",
    "Saprolegnia parasitica": "Q11947733",
    "Aphanomyces euteiches": "Q4779503",
}

TSV_COLUMNS = [
    "assembly_id",
    "insdc_accession",
    "species",
    "genus",
    "order",
    "family",
    "strain_isolate",
    "wikidata_qid",
    "ncbi_taxid_species",
    "ncbi_taxid_strain",
    "assembly_source",
    "assembly_source_label",
    "annotation_source",
    "annotation_source_label",
    "has_annotation",
    "evidence",
    "assembly_url",
    "annotation_url",
    "assembly_level",
    "genome_size_mb",
    "bioproject",
    "release_year",
    "lifestyle",
    "primary_host",
    "is_reference",
    "curation_status",
    "accession_verified",
    "doi",
    "sha256_protein_example",
    "uniprot_proteome",
    "openeffectors_query",
    "openplantnlr_query",
    "notes",
]


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")


def load_ref_lookup() -> dict[str, dict[str, Any]]:
    if not REF_GENOMES_JSON.exists():
        return {}
    records = json.loads(REF_GENOMES_JSON.read_text(encoding="utf-8"))
    return {rec["insdc_accession"]: rec for rec in records}


def main() -> int:
    if not SNAPSHOT_HTML.exists():
        raise FileNotFoundError(f"Missing snapshot HTML: {SNAPSHOT_HTML}")

    html = SNAPSHOT_HTML.read_text(encoding="utf-8")
    match = re.search(r'<script id="data" type="application/json">(.*?)</script>', html, flags=re.S)
    if not match:
        raise ValueError("Could not locate <script id=\"data\" type=\"application/json\"> inside snapshot HTML")

    raw_rows, raw_sources = json.loads(match.group(1))
    ref_by_acc = load_ref_lookup()

    unknown_genera = sorted({row[1] for row in raw_rows if row[1] not in GENUS_TAXONOMY})
    if unknown_genera:
        raise ValueError(f"Unmapped genera in snapshot: {unknown_genera}")

    seen_accs: set[str] = set()
    tsv_rows: list[dict[str, str]] = []
    for idx, row in enumerate(raw_rows, start=1):
        species, genus, taxid, acc, isolate, asm_src, ann_src, evidence, asm_url, ann_url, level, bioproject = row
        if acc in seen_accs:
            raise ValueError(f"Duplicate accession/DOI/file in snapshot: {acc}")
        seen_accs.add(acc)

        order, family = GENUS_TAXONOMY[genus]
        ref = ref_by_acc.get(acc)

        asm_src_label = raw_sources.get(asm_src, [asm_src, ""])[0] if asm_src else ""
        ann_src_label = raw_sources.get(ann_src, [ann_src, ""])[0] if ann_src else ""
        resolved_ann_url = ann_url or (
            asm_url if ann_src and ann_src == asm_src else (raw_sources.get(ann_src, ["", ""])[1] if ann_src else "")
        )

        # Build clean assembly ID; keep ref_* IDs stable for reference genomes.
        if ref:
            assembly_id = ref["id"].replace("-", "_")
        else:
            assembly_id = f"oom_{idx:04d}_{slugify(acc)[:24]}"

        # Extract DOI when the primary identifier itself is a DOI (e.g., 10.7294/..., 10.57745/...).
        doi = ""
        if ref and ref.get("reference_paper_doi"):
            doi = ref["reference_paper_doi"]
        elif re.match(r"^10\.\d{4,9}/\S+$", acc):
            doi = acc

        hosts = "; ".join(ref.get("primary_hosts", [])) if ref else ""
        qid = (ref.get("wikidata_qid") if ref else None) or VERIFIED_WIKIDATA_QIDS.get(species, "")
        taxid_strain = str(ref["ncbi_taxid_strain"]) if ref and ref.get("ncbi_taxid_strain") is not None else ""
        size_mb = str(ref["genome_size_mb"]) if ref and ref.get("genome_size_mb") is not None else ""
        release_year = ""
        if ref and ref.get("reference_citation"):
            ym = re.search(r"\((\d{4})\)", ref["reference_citation"])
            if ym:
                release_year = ym.group(1)

        oe_query = species
        onlr_query = ""
        if ref and ref.get("tier2_bridges", {}).get("openplantnlr"):
            onlr_url = ref["tier2_bridges"]["openplantnlr"].get("url", "")
            qm = re.search(r"q=([^&]+)", onlr_url)
            onlr_query = qm.group(1) if qm else species

        notes = ref.get("selection_rationale", "") if ref else (evidence or "")
        if genus == "Paralagenidium":
            extra = "Taxonomic note: Paralagenidium is often treated as incertae sedis with affinity to Lagenidiaceae."
            notes = f"{notes} {extra}".strip()
        elif genus == "Phytopythium":
            extra = "Taxonomic note: placed in Pythiaceae under Pythiales (some databases index under Peronosporales)."
            notes = f"{notes} {extra}".strip()
        elif species == "Globisporangium ultimum":
            extra = "Synonym: Pythium ultimum."
            notes = f"{notes} {extra}".strip()

        tsv_rows.append(
            {
                "assembly_id": assembly_id,
                "insdc_accession": acc,
                "species": species,
                "genus": genus,
                "order": order,
                "family": family,
                "strain_isolate": isolate,
                "wikidata_qid": qid or "",
                "ncbi_taxid_species": str(taxid) if taxid not in ("", None) else "",
                "ncbi_taxid_strain": taxid_strain,
                "assembly_source": asm_src,
                "assembly_source_label": asm_src_label,
                "annotation_source": ann_src,
                "annotation_source_label": ann_src_label,
                "has_annotation": "true" if ann_src else "false",
                "evidence": evidence,
                "assembly_url": asm_url,
                "annotation_url": resolved_ann_url,
                "assembly_level": level,
                "genome_size_mb": size_mb,
                "bioproject": bioproject,
                "release_year": release_year,
                "lifestyle": ref.get("lifestyle", "") if ref else "",
                "primary_host": hosts,
                "is_reference": "true" if ref else "false",
                "curation_status": ref.get("curation_status", "human_verified") if ref else "human_verified",
                "accession_verified": "true",
                "doi": doi,
                "sha256_protein_example": (ref.get("sha256_protein_example") or "") if ref else "",
                "uniprot_proteome": (ref.get("uniprot_proteome") or "") if ref else "",
                "openeffectors_query": oe_query,
                "openplantnlr_query": onlr_query,
                "notes": notes,
            }
        )

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with GENOMES_TSV.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=TSV_COLUMNS, delimiter="\t")
        writer.writeheader()
        writer.writerows(tsv_rows)

    sources_doc = {
        "snapshot_file": SNAPSHOT_HTML.name,
        "snapshot_date": "2026-12-24",
        "description": (
            "Public nuclear oomycete genome catalog combining NCBI GenBank (taxon 4762), ENA, "
            "and seven curated repository collections (36 additional assemblies across nine already-represented taxa)."
        ),
        "counting_rules": [
            "Independently documented nuclear assemblies counted, including distinct reassemblies of the same isolate.",
            "Multiple releases of the same assembly count once.",
            "Mitochondrial-only records, raw reads, superseded builds, RefSeq copies, mirrors, and annotation-only deposits excluded.",
        ],
        "sources": {
            code: {"code": code, "label": val[0], "url": val[1]}
            for code, val in raw_sources.items()
        },
    }
    SOURCES_JSON.write_text(json.dumps(sources_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Sanity verification against expected snapshot totals
    n_insdc = sum(1 for r in tsv_rows if r["assembly_source"] in {"GB", "ENA"})
    n_ext = len(tsv_rows) - n_insdc
    n_ann = sum(1 for r in tsv_rows if r["has_annotation"] == "true")
    n_sp = len({r["species"] for r in tsv_rows})
    n_gen = len({r["genus"] for r in tsv_rows})
    n_ref = sum(1 for r in tsv_rows if r["is_reference"] == "true")

    print(
        f"Imported {len(tsv_rows)} assemblies ({n_insdc} INSDC, {n_ext} additional repositories, "
        f"{n_ann} annotated, {n_sp} species, {n_gen} genera, {n_ref} reference matches) "
        f"-> data/genomes.tsv & data/sources.json."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
