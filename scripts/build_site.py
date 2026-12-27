#!/usr/bin/env python3
"""Compile OpenOomycetes data/ and manifest.json into static site/ assets.

Outputs:
  - site/data/portal_index.json  (unified frontend bundle + clade rollups + Stage 1/2 QC)
  - site/data/portal_bundle.js   (script-tag fallback for direct file:// opening)
  - site/manifest.json           (exact copy for OpenLifeAtlas polling via GitHub Pages)

Standard-library only (Python 3.9+ / 3.10+).
"""

from __future__ import annotations

import csv
import json
import shutil
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
SITE_DIR = ROOT / "site"
SITE_DATA_DIR = SITE_DIR / "data"
MANIFEST_PATH = ROOT / "manifest.json"


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_bool(value: str | None) -> bool:
    return (value or "").strip().lower() in {"true", "1", "yes"}


def parse_optional_int(value: str | None) -> int | None:
    raw = (value or "").strip()
    return int(raw) if raw else None


def parse_optional_float(value: str | None) -> float | None:
    raw = (value or "").strip()
    return float(raw) if raw else None


def parse_optional_str(value: str | None) -> str | None:
    raw = (value or "").strip()
    return raw or None


def load_qc_tsv(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    lookup: dict[str, dict[str, Any]] = {}
    with path.open("r", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            acc = (row.get("insdc_accession") or "").strip()
            if not acc:
                continue
            s_pct = parse_optional_float(row.get("compleasm_S_pct"))
            d_pct = parse_optional_float(row.get("compleasm_D_pct"))
            c_pct = parse_optional_float(row.get("compleasm_C_pct"))
            if c_pct is None and s_pct is not None and d_pct is not None:
                c_pct = round(s_pct + d_pct, 2)
            lookup[acc] = {
                "total_bp": parse_optional_int(row.get("total_bp")),
                "scaffolds": parse_optional_int(row.get("scaffolds")),
                "max_contig_bp": parse_optional_int(row.get("max_contig_bp")),
                "n50": parse_optional_int(row.get("n50")),
                "l50": parse_optional_int(row.get("l50")),
                "n90": parse_optional_int(row.get("n90")),
                "gc_pct": parse_optional_float(row.get("gc_pct")),
                "n_pct": parse_optional_float(row.get("n_pct")),
                "gap_count": parse_optional_int(row.get("gap_count")),
                "lineage": parse_optional_str(row.get("lineage")),
                "C": c_pct,
                "S": s_pct,
                "D": d_pct,
                "F": parse_optional_float(row.get("compleasm_F_pct")),
                "I": parse_optional_float(row.get("compleasm_I_pct")),
                "M": parse_optional_float(row.get("compleasm_M_pct")),
                "triage_tier": parse_optional_str(row.get("triage_tier")),
            }
    return lookup


def load_genomes(
    path: Path,
    qc1_by_acc: dict[str, dict[str, Any]],
    qc2_by_acc: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            species = (row.get("species") or "").strip()
            acc = row["insdc_accession"].strip()
            ann_src = parse_optional_str(row.get("annotation_source"))
            has_ann = parse_bool(row.get("has_annotation")) if row.get("has_annotation") else bool(ann_src)
            qc1 = qc1_by_acc.get(acc)
            qc2 = qc2_by_acc.get(acc)
            genome_mb = parse_optional_float(row.get("genome_size_mb"))
            if qc1 and qc1.get("total_bp"):
                genome_mb = round(qc1["total_bp"] / 1e6, 2)

            hosts = [
                h.strip()
                for h in (row.get("primary_host") or "").split(";")
                if h.strip() and h.strip() != "N/A (free-living)"
            ]
            records.append(
                {
                    "assembly_id": row["assembly_id"].strip(),
                    "insdc_accession": acc,
                    "species": species,
                    "genus": (row.get("genus") or species.split()[0]).strip(),
                    "order": (row.get("order") or "").strip(),
                    "family": (row.get("family") or "").strip(),
                    "strain_isolate": (row.get("strain_isolate") or "").strip(),
                    "wikidata_qid": parse_optional_str(row.get("wikidata_qid")),
                    "ncbi_taxid_species": parse_optional_int(row.get("ncbi_taxid_species")),
                    "ncbi_taxid_strain": parse_optional_int(row.get("ncbi_taxid_strain")),
                    "assembly_source": parse_optional_str(row.get("assembly_source")) or "GB",
                    "assembly_source_label": parse_optional_str(row.get("assembly_source_label")) or "",
                    "annotation_source": ann_src,
                    "annotation_source_label": parse_optional_str(row.get("annotation_source_label")) or "",
                    "has_annotation": has_ann,
                    "evidence": (row.get("evidence") or "").strip(),
                    "assembly_url": parse_optional_str(row.get("assembly_url")),
                    "annotation_url": parse_optional_str(row.get("annotation_url")),
                    "assembly_level": (row.get("assembly_level") or "").strip(),
                    "genome_size_mb": genome_mb,
                    "bioproject": parse_optional_str(row.get("bioproject")),
                    "release_year": parse_optional_int(row.get("release_year")),
                    "lifestyle": (row.get("lifestyle") or "").strip(),
                    "primary_hosts": hosts,
                    "is_reference": parse_bool(row.get("is_reference")),
                    "curation_status": (row.get("curation_status") or "human_verified").strip(),
                    "accession_verified": parse_bool(row.get("accession_verified")),
                    "doi": parse_optional_str(row.get("doi")),
                    "sha256_protein_example": parse_optional_str(row.get("sha256_protein_example")),
                    "uniprot_proteome": parse_optional_str(row.get("uniprot_proteome")),
                    "openeffectors_query": parse_optional_str(row.get("openeffectors_query")),
                    "openplantnlr_query": parse_optional_str(row.get("openplantnlr_query")),
                    "notes": (row.get("notes") or "").strip(),
                    "triage_tier": qc1["triage_tier"] if qc1 else "pending",
                    "qc_stage1": (
                        {
                            "total_bp": qc1["total_bp"],
                            "scaffolds": qc1["scaffolds"],
                            "n50": qc1["n50"],
                            "l50": qc1["l50"],
                            "n90": qc1["n90"],
                            "gc_pct": qc1["gc_pct"],
                            "n_pct": qc1["n_pct"],
                            "gap_count": qc1["gap_count"],
                            "C": qc1["C"],
                            "S": qc1["S"],
                            "D": qc1["D"],
                            "F": qc1["F"],
                            "I": qc1["I"],
                            "M": qc1["M"],
                        }
                        if qc1
                        else None
                    ),
                    "qc_stage2": (
                        {
                            "lineage": qc2["lineage"] or "oomycota_odb12",
                            "C": qc2["C"],
                            "S": qc2["S"],
                            "D": qc2["D"],
                            "F": qc2["F"],
                            "I": qc2["I"],
                            "M": qc2["M"],
                        }
                        if qc2
                        else None
                    ),
                }
            )
    return records


def annotate_clade_tree(
    node: dict[str, Any],
    stats_by_genus: dict[str, dict[str, Any]],
    stats_by_species: dict[str, dict[str, Any]],
    ref_species_aliases: set[str],
    lineage: list[str] | None = None,
) -> dict[str, Any]:
    path = (lineage or []) + [node["clade_name"]]
    annotated_children = [
        annotate_clade_tree(
            child,
            stats_by_genus,
            stats_by_species,
            ref_species_aliases,
            path,
        )
        for child in node.get("children", [])
    ]

    rank = node.get("rank")
    if rank == "species":
        st = stats_by_species.get(node["clade_name"], {})
        asm_count = st.get("assemblies", 0)
        ann_count = st.get("annotated", 0)
        tier_a = st.get("tier_a", 0)
        sp_count = 1 if asm_count > 0 else 0
        ref_count = 1 if node["clade_name"] in ref_species_aliases else 0
    elif rank == "genus":
        st = stats_by_genus.get(node["clade_name"], {})
        asm_count = st.get("assemblies", 0)
        ann_count = st.get("annotated", 0)
        tier_a = st.get("tier_a", 0)
        sp_count = len(st.get("species", set()))
        ref_count = st.get("references", 0)
    elif rank == "order":
        asm_count = sum(c["stats"]["assemblies"] for c in annotated_children)
        ann_count = sum(c["stats"]["annotated"] for c in annotated_children)
        tier_a = sum(c["stats"]["tier_a"] for c in annotated_children)
        sp_count = sum(c["stats"]["species"] for c in annotated_children)
        ref_count = sum(c["stats"]["reference_genomes"] for c in annotated_children)
    else:
        asm_count = sum(c["stats"]["assemblies"] for c in annotated_children)
        ann_count = sum(c["stats"]["annotated"] for c in annotated_children)
        tier_a = sum(c["stats"]["tier_a"] for c in annotated_children)
        sp_count = sum(c["stats"]["species"] for c in annotated_children)
        ref_count = sum(c["stats"]["reference_genomes"] for c in annotated_children)

    out = {k: v for k, v in node.items() if k != "children"}
    out["lineage_path"] = path
    out["stats"] = {
        "assemblies": asm_count,
        "annotated": ann_count,
        "tier_a": tier_a,
        "species": sp_count,
        "reference_genomes": ref_count,
    }
    out["children"] = annotated_children
    return out


def validate_cross_references(
    ref_genomes: list[dict[str, Any]],
    assemblies: list[dict[str, Any]],
    literature: list[dict[str, Any]],
) -> None:
    asm_accessions = {a["insdc_accession"] for a in assemblies}
    for ref in ref_genomes:
        acc = ref["insdc_accession"]
        if acc not in asm_accessions:
            raise ValueError(f"ref_genomes.json entry {ref['id']} references unknown assembly accession {acc!r}")

    for paper in literature:
        for acc in paper.get("assembly_accessions", []):
            if acc not in asm_accessions:
                raise ValueError(f"literature.json entry {paper['id']} references unknown assembly accession {acc!r}")


def main() -> int:
    manifest = load_json(MANIFEST_PATH)
    clades_doc = load_json(DATA_DIR / "clades.json")
    qc1_by_acc = load_qc_tsv(DATA_DIR / "assembly_qc_stage1.tsv")
    qc2_by_acc = load_qc_tsv(DATA_DIR / "assembly_qc_stage2.tsv")
    assemblies = load_genomes(DATA_DIR / "genomes.tsv", qc1_by_acc, qc2_by_acc)
    ref_genomes = load_json(DATA_DIR / "ref_genomes.json")
    literature = load_json(DATA_DIR / "literature.json")
    sources_path = DATA_DIR / "sources.json"
    sources_doc = load_json(sources_path) if sources_path.exists() else {"sources": {}}
    refseq_catalog_path = DATA_DIR / "refseq_catalog.json"
    refseq_catalog = load_json(refseq_catalog_path) if refseq_catalog_path.exists() else {"totals": {}, "assemblies": []}

    # Index RefSeq summary by matched GenBank assembly accession for cross-tab links.
    refseq_by_gca: dict[str, dict[str, Any]] = {}
    asm_acc_set = {a["insdc_accession"] for a in assemblies}
    for rs in refseq_catalog.get("assemblies", []):
        m_gca = rs.get("matched_genomes_tsv_accession")
        if m_gca:
            if m_gca not in asm_acc_set:
                raise ValueError(f"refseq_catalog.json entry {rs['refseq_accession']} references unknown GCA {m_gca!r}")
            refseq_by_gca[m_gca] = {
                "refseq_accession": rs["refseq_accession"],
                "paired_genbank_accession": rs.get("paired_genbank_accession"),
                "matched_genomes_tsv_note": rs.get("matched_genomes_tsv_note") or "",
                "gene_count": rs["gene_count"],
                "protein_count": rs["protein_count"],
                "genes_with_go": rs.get("genes_with_go", 0),
                "effector_annotated_count": rs.get("effector_annotated_count", 0),
                "annotation_release_date": rs.get("annotation_release_date"),
                "ftp_url": rs.get("ftp_url"),
            }
    for asm in assemblies:
        asm["refseq"] = refseq_by_gca.get(asm["insdc_accession"])

    # Attach Stage 1, Stage 2 QC, and RefSeq link directly onto ref_genomes entries for instant rendering
    asm_by_acc = {a["insdc_accession"]: a for a in assemblies}
    ref_enriched: list[dict[str, Any]] = []
    for ref in ref_genomes:
        item = dict(ref)
        asm = asm_by_acc.get(ref["insdc_accession"])
        if asm:
            item["triage_tier"] = asm["triage_tier"]
            item["qc_stage1"] = asm["qc_stage1"]
            item["qc_stage2"] = asm["qc_stage2"]
            item["refseq"] = asm["refseq"]
            if asm["qc_stage1"] and asm["qc_stage1"]["total_bp"]:
                item["genome_size_mb"] = round(asm["qc_stage1"]["total_bp"] / 1e6, 1)
        ref_enriched.append(item)

    validate_cross_references(ref_genomes, assemblies, literature)

    stats_by_genus: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"assemblies": 0, "annotated": 0, "tier_a": 0, "references": 0, "species": set()}
    )
    stats_by_species: dict[str, dict[str, Any]] = defaultdict(lambda: {"assemblies": 0, "annotated": 0, "tier_a": 0})
    for asm in assemblies:
        g = stats_by_genus[asm["genus"]]
        g["assemblies"] += 1
        g["species"].add(asm["species"])
        if asm["has_annotation"]:
            g["annotated"] += 1
        if asm["triage_tier"] == "A_high_quality":
            g["tier_a"] += 1
        if asm["is_reference"]:
            g["references"] += 1

        s = stats_by_species[asm["species"]]
        s["assemblies"] += 1
        if asm["has_annotation"]:
            s["annotated"] += 1
        if asm["triage_tier"] == "A_high_quality":
            s["tier_a"] += 1

    ref_species_aliases: set[str] = set()
    for rec in ref_genomes:
        ref_species_aliases.add(rec["species"])
        if rec.get("species_alias"):
            ref_species_aliases.add(rec["species_alias"])

    annotated_root = annotate_clade_tree(
        clades_doc["root"],
        stats_by_genus,
        stats_by_species,
        ref_species_aliases,
    )

    all_orders_seen: list[str] = []

    def collect_orders(node: dict[str, Any]) -> None:
        if node.get("rank") == "order":
            all_orders_seen.append(node["clade_name"])
        for child in node.get("children", []):
            collect_orders(child)

    collect_orders(annotated_root)

    rolled_asm = annotated_root["stats"]["assemblies"]
    if rolled_asm != len(assemblies):
        raise ValueError(f"Clade tree assembly rollup ({rolled_asm}) != genomes.tsv count ({len(assemblies)})")

    genera_summary = sorted(
        [
            {
                "genus": genus,
                "assemblies": st["assemblies"],
                "species": len(st["species"]),
                "annotated": st["annotated"],
                "tier_a": st["tier_a"],
                "references": st["references"],
            }
            for genus, st in stats_by_genus.items()
        ],
        key=lambda row: (-row["assemblies"], row["genus"]),
    )

    source_counts: dict[str, int] = defaultdict(int)
    level_counts: dict[str, int] = defaultdict(int)
    tier_counts: Counter[str] = Counter()
    for asm in assemblies:
        source_counts[asm["assembly_source"]] += 1
        level_counts[asm["assembly_level"] or "Unreported"] += 1
        tier_counts[asm["triage_tier"]] += 1

    literature_sorted = sorted(literature, key=lambda item: (item.get("year", 0), item.get("id", "")), reverse=True)

    portal_index = {
        "schema_version": manifest["schema_version"],
        "generated_at": manifest.get("release", {}).get("updated_at") or manifest.get("updated_at"),
        "manifest_summary": {
            "id": manifest.get("id", manifest["atlas_id"]),
            "name": manifest.get("name", manifest["title"]),
            "tier": manifest.get("tier", 1),
            "status": manifest.get("status", "alpha"),
            "version": manifest.get("release", {}).get("version", manifest.get("version", "")),
            "updated_at": manifest.get("release", {}).get("updated_at", manifest.get("updated_at", "")),
            "updated_date": manifest.get("updated_at", ""),
            "taxonomy": manifest["taxonomy"],
            "curation": manifest.get("curation", {}),
            "child_portals": manifest.get("child_portals", []),
            "related_portals": manifest.get("related_portals", []),
            "license_data": manifest.get("release", {}).get("license_data", manifest.get("license", "CC-BY-4.0")),
            "license_code": manifest.get("release", {}).get("license_code", "MIT"),
            "urls": manifest.get("urls", {}),
            "identifiers_supported": manifest.get("identifiers_supported", []),
        },
        "counts": manifest.get("counts", {}),
        "pillars": manifest.get("pillars", {}),
        "qc": manifest.get("qc", {}),
        "refseq": refseq_catalog,
        "tier_counts": {
            "A_high_quality": tier_counts.get("A_high_quality", 0),
            "B_usable_draft": tier_counts.get("B_usable_draft", 0),
            "C_high_dup": tier_counts.get("C_high_dup", 0),
            "D_incomplete": tier_counts.get("D_incomplete", 0),
            "pending": tier_counts.get("pending", 0),
        },
        "orders": all_orders_seen,
        "genera_summary": genera_summary,
        "source_counts": dict(sorted(source_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        "level_counts": dict(sorted(level_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        "sources": sources_doc,
        "ref_genomes": ref_enriched,
        "assemblies": assemblies,
        "literature": literature_sorted,
        "clades": {
            "title": clades_doc.get("title", "Oomycota Phylogenomic Clade Topology"),
            "description": clades_doc.get("description", ""),
            "consensus_basis": clades_doc.get("consensus_basis", []),
            "root": annotated_root,
        },
    }

    SITE_DATA_DIR.mkdir(parents=True, exist_ok=True)
    index_path = SITE_DATA_DIR / "portal_index.json"
    compact_json = json.dumps(portal_index, separators=(",", ":"), ensure_ascii=False)
    index_path.write_text(compact_json + "\n", encoding="utf-8")

    # Emit JS fallback bundle so double-clicking site/index.html (file://) works without CORS errors.
    credits_path = SITE_DIR / "assets" / "images" / "CREDITS.json"
    credits_data = load_json(credits_path) if credits_path.exists() else []
    safe_portal_js = (
        compact_json
        .replace("</", "<\\/")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )
    safe_credits_js = (
        json.dumps(credits_data, separators=(",", ":"), ensure_ascii=False)
        .replace("</", "<\\/")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )
    bundle_path = SITE_DATA_DIR / "portal_bundle.js"
    bundle_path.write_text(
        f"window.__OPENOOMYCETES_PORTAL_DATA__ = {safe_portal_js};\n"
        f"window.__OPENOOMYCETES_CREDITS__ = {safe_credits_js};\n",
        encoding="utf-8",
    )

    shutil.copyfile(MANIFEST_PATH, SITE_DIR / "manifest.json")
    if refseq_catalog_path.exists():
        site_refseq_dir = SITE_DATA_DIR / "refseq"
        site_refseq_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(refseq_catalog_path, site_refseq_dir / "catalog.json")

    expected_frontend = ("index.html", "styles.css", "app.js")
    missing_frontend = [name for name in expected_frontend if not (SITE_DIR / name).exists()]
    if missing_frontend:
        print(f"WARNING: missing frontend files in site/: {', '.join(missing_frontend)}", file=sys.stderr)

    size_kb = index_path.stat().st_size / 1024
    bundle_kb = bundle_path.stat().st_size / 1024
    rs_tot = refseq_catalog.get("totals", {})
    print(
        f"Built site/data/portal_index.json ({size_kb:.1f} KiB), site/data/portal_bundle.js ({bundle_kb:.1f} KiB), "
        f"and copied site/manifest.json "
        f"[{len(ref_enriched)} ref, {len(assemblies)} assemblies, {len(qc1_by_acc)} Stage 1 QC, "
        f"{len(qc2_by_acc)} Stage 2 QC, {rs_tot.get('assemblies', 0)} RefSeq "
        f"({rs_tot.get('genes', 0):,} genes, {rs_tot.get('proteins', 0):,} proteins), "
        f"{len(genera_summary)} genera, {len(all_orders_seen)} orders]."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
