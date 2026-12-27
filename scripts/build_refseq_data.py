#!/usr/bin/env python3
"""Parse downloaded NCBI RefSeq Oomycota packages from data/refseq_raw/ into
compact static-site shards under site/data/refseq/ and metadata at data/refseq_catalog.json.

Outputs:
  - data/refseq_catalog.json                  (committed summary & provenance index)
  - site/data/refseq/catalog.json             (copy for direct frontend access)
  - site/data/refseq/genes/<GCF>.json.gz      (per-assembly gene records + GO terms)
  - site/data/refseq/proteins/<GCF>.json.gz   (per-assembly protein records + SHA-256 + MW + GO)
  - site/data/refseq/seqs/<GCF>.faa.gz        (copied official RefSeq protein FASTAs)

Standard-library only (Python 3.9+).
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import re
import shutil
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "refseq_raw"
GENOMES_TSV = DATA_DIR / "genomes.tsv"
CATALOG_OUT = DATA_DIR / "refseq_catalog.json"
SITE_REFSEQ_DIR = ROOT / "site" / "data" / "refseq"

# Average residue molecular weights (Da); add 18.015 Da for terminal H2O.
AA_WEIGHTS: dict[str, float] = {
    "A": 71.0788, "R": 156.1875, "N": 114.1038, "D": 115.0886, "C": 103.1388,
    "E": 129.1155, "Q": 128.1307, "G": 57.0519, "H": 137.1411, "I": 113.1594,
    "L": 113.1594, "K": 128.1741, "M": 131.1926, "F": 147.1766, "P": 97.1167,
    "S": 87.0782, "T": 101.1051, "W": 186.2132, "Y": 163.1760, "V": 99.1326,
    "U": 150.0388, "O": 237.3018, "B": 114.5962, "Z": 128.6231, "J": 113.1594,
    "X": 110.0,
}

# Fallback taxonomy for any RefSeq accession whose paired GCA_ version differs from genomes.tsv
SPECIES_CLEAN_RE = re.compile(r"^([A-Z][a-z]+ [a-z]+)\b")
HYPOTHETICAL_RE = re.compile(
    r"^(hypothetical protein|uncharacterized protein|predicted protein|unnamed protein product|unknown protein)\b",
    re.I,
)
EFFECTOR_RE = re.compile(r"\b(rxlr|crinkler|crn|elicitin|nep1|nlp|chxc|avr\w*|effector)\b", re.I)


def calc_mw_kda(seq: str) -> float:
    if not seq:
        return 0.0
    total = 18.015 + sum(AA_WEIGHTS.get(ch, 110.0) for ch in seq)
    return round(total / 1000.0, 2)


def sha256_protein(seq: str) -> str:
    return hashlib.sha256(seq.encode("ascii")).hexdigest()


def load_genomes_index() -> dict[str, dict[str, str]]:
    with GENOMES_TSV.open("r", encoding="utf-8", newline="") as handle:
        return {row["insdc_accession"]: row for row in csv.DictReader(handle, delimiter="\t")}


def parse_gaf(gaf_path: Path | None) -> tuple[dict[str, list[str]], int]:
    """Return GeneID -> sorted unique GO IDs and total annotation line count."""
    if gaf_path is None or not gaf_path.exists():
        return {}, 0
    by_gene: dict[str, set[str]] = defaultdict(set)
    total_terms = 0
    with gzip.open(gaf_path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if not line or line.startswith("!"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 5:
                continue
            gene_id = parts[1].strip()
            go_id = parts[4].strip()
            if gene_id and go_id.startswith("GO:"):
                by_gene[gene_id].add(go_id)
                total_terms += 1
    return {gid: sorted(terms) for gid, terms in by_gene.items()}, total_terms


def parse_gff_exons(gff_path: Path) -> dict[str, int]:
    """Map GeneID -> max exon count across any child transcript/feature."""
    rna_to_gene: dict[str, str] = {}
    gene_id_attr_to_geneid: dict[str, str] = {}
    exon_counts_by_parent: Counter[str] = Counter()

    with gzip.open(gff_path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if not line or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 9:
                continue
            ftype = parts[2]
            if ftype not in {"gene", "pseudogene", "mRNA", "rRNA", "tRNA", "ncRNA", "lnc_RNA", "transcript", "exon"}:
                continue
            attrs: dict[str, str] = {}
            for seg in parts[8].split(";"):
                if "=" in seg:
                    k, v = seg.split("=", 1)
                    attrs[k] = unquote(v)

            if ftype in {"gene", "pseudogene"}:
                gid_attr = attrs.get("ID", "")
                dbx = attrs.get("Dbxref", "")
                m = re.search(r"GeneID:(\d+)", dbx)
                if gid_attr and m:
                    gene_id_attr_to_geneid[gid_attr] = m.group(1)
            elif ftype == "exon":
                parents = attrs.get("Parent", "")
                for parent in parents.split(","):
                    if parent:
                        exon_counts_by_parent[parent] += 1
            else:
                tid = attrs.get("ID", "")
                parent = attrs.get("Parent", "").split(",")[0]
                if tid and parent:
                    rna_to_gene[tid] = parent

    gene_exons: dict[str, int] = {}
    for parent_id, cnt in exon_counts_by_parent.items():
        gene_attr = rna_to_gene.get(parent_id, parent_id)
        gene_id = gene_id_attr_to_geneid.get(gene_attr)
        if gene_id:
            if cnt > gene_exons.get(gene_id, 0):
                gene_exons[gene_id] = cnt
    return gene_exons


def parse_protein_fasta(faa_path: Path, species_label: str) -> dict[str, dict[str, Any]]:
    """Parse protein FASTA into protein_acc -> {length_aa, mw_kda, sha256, product}."""
    proteins: dict[str, dict[str, Any]] = {}
    cur_acc: str | None = None
    cur_product = ""
    cur_chunks: list[str] = []

    def flush() -> None:
        nonlocal cur_acc, cur_product, cur_chunks
        if cur_acc is None:
            return
        seq = "".join(cur_chunks).upper().replace(" ", "").replace("\t", "").rstrip("*")
        proteins[cur_acc] = {
            "length_aa": len(seq),
            "mw_kda": calc_mw_kda(seq),
            "sha256": sha256_protein(seq),
            "product": cur_product,
        }
        cur_acc = None
        cur_product = ""
        cur_chunks = []

    bracket_suffix = re.compile(r"\s*\[[^\]]+\]\s*$")
    with gzip.open(faa_path, "rt", encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            line = raw.strip()
            if not line:
                continue
            if line.startswith(">"):
                flush()
                head = line[1:].strip()
                parts = head.split(None, 1)
                cur_acc = parts[0]
                desc = parts[1] if len(parts) > 1 else ""
                cur_product = bracket_suffix.sub("", desc).strip()
            else:
                cur_chunks.append(line)
    flush()
    return proteins


def write_json_gz(path: Path, payload: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    tmp = path.with_suffix(path.suffix + ".part")
    # Deterministic mtime=0 gzip header so rebuilds produce identical bytes.
    with tmp.open("wb") as raw_out:
        with gzip.GzipFile(filename="", mode="wb", compresslevel=6, fileobj=raw_out, mtime=0) as gz_out:
            gz_out.write(raw)
    tmp.replace(path)
    return path.stat().st_size


def build_one(asm_meta: dict[str, Any], genomes_by_acc: dict[str, dict[str, str]]) -> dict[str, Any]:
    acc = asm_meta["refseq_accession"]
    asm_dir = RAW_DIR / acc
    files = asm_meta["files"]

    matched_acc = asm_meta.get("matched_genomes_tsv_accession")
    g_row = genomes_by_acc.get(matched_acc or "")

    # Canonical species binomial & taxonomy
    org_name = asm_meta.get("organism_name") or ""
    m_sp = SPECIES_CLEAN_RE.match(org_name)
    species = g_row["species"] if g_row else (m_sp.group(1) if m_sp else org_name)
    genus = g_row["genus"] if g_row else species.split()[0]
    order = g_row["order"] if g_row else ""
    family = g_row["family"] if g_row else ""
    strain = (
        (asm_meta.get("infraspecific_names") or {}).get("strain")
        or (asm_meta.get("infraspecific_names") or {}).get("isolate")
        or ""
    )
    if not strain and g_row:
        cand = (g_row.get("strain_isolate") or "").split("/")[0].strip()
        if cand and cand.lower() != f"{species} genome".lower() and cand != asm_meta.get("assembly_name"):
            strain = cand
    is_ref = bool(g_row and g_row.get("is_reference") == "true")

    ft_path = asm_dir / files["feature_table.txt.gz"]["filename"]
    gff_path = asm_dir / files["genomic.gff.gz"]["filename"]
    faa_path = asm_dir / files["protein.faa.gz"]["filename"]
    gaf_path = (asm_dir / files["gene_ontology.gaf.gz"]["filename"]) if "gene_ontology.gaf.gz" in files else None

    go_by_gene, go_term_assignments = parse_gaf(gaf_path)
    exons_by_gene = parse_gff_exons(gff_path)
    fasta_prots = parse_protein_fasta(faa_path, species)

    genes_by_id: dict[str, dict[str, Any]] = {}
    gene_order: list[str] = []
    # Map protein_acc -> metadata from feature table CDS rows
    cds_by_prot: dict[str, dict[str, Any]] = {}
    gene_rnas: dict[str, list[tuple[int, str, str]]] = defaultdict(list)  # gene_id -> [(prod_len, rna_acc, name)]
    gene_prots: dict[str, list[tuple[int, str, str, str]]] = defaultdict(list)  # gene_id -> [(aa_len, prot_acc, rna_acc, name)]

    with gzip.open(ft_path, "rt", encoding="utf-8", errors="replace") as fh:
        header = [c.strip() for c in fh.readline().lstrip("#").rstrip("\n").split("\t")]
        for row in csv.DictReader(fh, fieldnames=header, delimiter="\t"):
            ftype = row.get("feature", "")
            gid = (row.get("GeneID") or "").strip()
            if not gid:
                continue

            if ftype == "gene":
                start = int(row["start"]) if row.get("start") else 0
                end = int(row["end"]) if row.get("end") else 0
                length_bp = int(row["feature_interval_length"]) if row.get("feature_interval_length") else max(0, end - start + 1)
                genes_by_id[gid] = {
                    "gene_id": gid,
                    "locus_tag": (row.get("locus_tag") or "").strip(),
                    "symbol": (row.get("symbol") or "").strip(),
                    "biotype": (row.get("class") or "unspecified").strip(),
                    "chrom": (row.get("chromosome") or "").strip(),
                    "genomic_acc": (row.get("genomic_accession") or "").strip(),
                    "start": start,
                    "end": end,
                    "strand": (row.get("strand") or "").strip(),
                    "length_bp": length_bp,
                    "exons": exons_by_gene.get(gid, 0),
                    "partial": 1 if "partial" in (row.get("attributes") or "").lower() else 0,
                }
                gene_order.append(gid)
            elif ftype in {"mRNA", "rRNA", "tRNA", "ncRNA", "lnc_RNA", "precursor_RNA"}:
                r_acc = (row.get("product_accession") or "").strip()
                r_name = (row.get("name") or "").strip()
                r_len = int(row["product_length"]) if (row.get("product_length") or "").isdigit() else 0
                if r_acc or r_name:
                    gene_rnas[gid].append((r_len, r_acc, r_name))
            elif ftype == "CDS":
                p_acc = (row.get("product_accession") or "").strip()
                if not p_acc:
                    continue
                r_acc = (row.get("related_accession") or "").strip()
                p_name = (row.get("name") or "").strip()
                p_len = int(row["product_length"]) if (row.get("product_length") or "").isdigit() else 0
                gene_prots[gid].append((p_len, p_acc, r_acc, p_name))
                cds_by_prot[p_acc] = {
                    "gene_id": gid,
                    "locus_tag": (row.get("locus_tag") or "").strip(),
                    "rna_acc": r_acc,
                    "name": p_name,
                    "genomic_acc": (row.get("genomic_accession") or "").strip(),
                    "chrom": (row.get("chromosome") or "").strip(),
                    "start": int(row["start"]) if row.get("start") else 0,
                    "end": int(row["end"]) if row.get("end") else 0,
                    "strand": (row.get("strand") or "").strip(),
                    "partial": 1 if "partial" in (row.get("attributes") or "").lower() else 0,
                }

    # Build genes shard rows
    biotype_counts: Counter[str] = Counter()
    gene_rows: list[list[Any]] = []
    genes_with_go = 0
    for gid in gene_order:
        g = genes_by_id[gid]
        biotype_counts[g["biotype"]] += 1

        prots = sorted(gene_prots.get(gid, []), key=lambda t: (-t[0], t[1]))
        rnas = sorted(gene_rnas.get(gid, []), key=lambda t: (-t[0], t[1]))
        primary_prot = prots[0][1] if prots else ""
        primary_rna = (prots[0][2] if prots and prots[0][2] else (rnas[0][1] if rnas else ""))
        isoforms = len({p[1] for p in prots}) if prots else len({r[1] for r in rnas if r[1]})

        # Prefer CDS product name; fall back to RNA name; keep locus_tag clean.
        name = ""
        if prots and prots[0][3]:
            name = prots[0][3]
        elif rnas and rnas[0][2]:
            name = rnas[0][2]
        elif g["biotype"] == "pseudogene":
            name = "pseudogene"

        # If CDS name is generic hypothetical while FASTA header is more specific, prefer FASTA header.
        if primary_prot and primary_prot in fasta_prots:
            fa_name = fasta_prots[primary_prot]["product"]
            if fa_name and (not name or HYPOTHETICAL_RE.match(name)) and not HYPOTHETICAL_RE.match(fa_name):
                name = fa_name

        go_ids = go_by_gene.get(gid, [])
        if go_ids:
            genes_with_go += 1

        gene_rows.append([
            gid,
            g["locus_tag"],
            g["symbol"],
            g["biotype"],
            g["chrom"],
            g["genomic_acc"],
            g["start"],
            g["end"],
            g["strand"],
            g["length_bp"],
            g["exons"],
            name,
            primary_rna,
            primary_prot,
            len(go_ids),
            "|".join(go_ids),
            g["partial"],
            isoforms,
        ])

    # Build proteins shard rows (every protein in protein.faa.gz)
    protein_rows: list[list[Any]] = []
    named_count = 0
    hypo_count = 0
    effector_count = 0
    proteins_with_go = 0
    total_aa = 0
    example_sha256: dict[str, Any] | None = None

    for p_acc in sorted(fasta_prots.keys()):
        fa = fasta_prots[p_acc]
        cds = cds_by_prot.get(p_acc, {})
        gid = cds.get("gene_id", "")
        locus_tag = cds.get("locus_tag", "")
        rna_acc = cds.get("rna_acc", "")
        # Strip trailing locus_tag echoed in some RefSeq FASTA headers like "hypothetical protein CCR75_008781"
        product = fa["product"] or cds.get("name", "")
        if locus_tag and product.endswith(" " + locus_tag):
            product = product[: -(len(locus_tag) + 1)].strip()
        is_hypo = 1 if (not product or HYPOTHETICAL_RE.match(product)) else 0
        if is_hypo:
            hypo_count += 1
        else:
            named_count += 1
        if EFFECTOR_RE.search(product):
            effector_count += 1
            if example_sha256 is None:
                example_sha256 = {
                    "protein_acc": p_acc,
                    "product": product,
                    "length_aa": fa["length_aa"],
                    "sha256": fa["sha256"],
                }

        go_ids = go_by_gene.get(gid, []) if gid else []
        if go_ids:
            proteins_with_go += 1
        total_aa += fa["length_aa"]

        protein_rows.append([
            p_acc,
            gid,
            locus_tag,
            rna_acc,
            fa["length_aa"],
            fa["mw_kda"],
            fa["sha256"],
            product,
            is_hypo,
            len(go_ids),
            "|".join(go_ids),
            cds.get("partial", 0),
        ])

    if example_sha256 is None and protein_rows:
        # Pick the first named protein, else first protein
        pick = next((r for r in protein_rows if r[8] == 0), protein_rows[0])
        example_sha256 = {
            "protein_acc": pick[0],
            "product": pick[7],
            "length_aa": pick[4],
            "sha256": pick[6],
        }

    genes_out = SITE_REFSEQ_DIR / "genes" / f"{acc}.json.gz"
    prots_out = SITE_REFSEQ_DIR / "proteins" / f"{acc}.json.gz"
    seqs_out = SITE_REFSEQ_DIR / "seqs" / f"{acc}.faa.gz"
    seqs_out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(faa_path, seqs_out)

    genes_gz_bytes = write_json_gz(
        genes_out,
        {
            "accession": acc,
            "species": species,
            "strain": strain,
            "order": order,
            "fields": [
                "gene_id", "locus_tag", "symbol", "biotype", "chrom", "genomic_acc",
                "start", "end", "strand", "length_bp", "exons", "name",
                "rna_acc", "protein_acc", "go_count", "go_ids", "partial", "isoforms",
            ],
            "rows": gene_rows,
        },
    )
    prots_gz_bytes = write_json_gz(
        prots_out,
        {
            "accession": acc,
            "species": species,
            "strain": strain,
            "order": order,
            "checksum_spec": "SHA-256 of uppercase amino acid sequence with whitespace and trailing '*' stop codon removed.",
            "fields": [
                "protein_acc", "gene_id", "locus_tag", "rna_acc", "length_aa",
                "mw_kda", "sha256", "product", "is_hypothetical", "go_count", "go_ids", "partial",
            ],
            "rows": protein_rows,
        },
    )
    faa_gz_bytes = seqs_out.stat().st_size

    summary = {
        "refseq_accession": acc,
        "paired_genbank_accession": asm_meta.get("paired_genbank_accession"),
        "matched_genomes_tsv_accession": matched_acc,
        "matched_genomes_tsv_note": asm_meta.get("matched_genomes_tsv_note") or "",
        "is_reference_genome": is_ref,
        "species": species,
        "genus": genus,
        "order": order,
        "family": family,
        "strain": strain,
        "organism_name": org_name,
        "tax_id": asm_meta.get("tax_id"),
        "assembly_name": asm_meta.get("assembly_name"),
        "assembly_level": asm_meta.get("assembly_level"),
        "refseq_category": asm_meta.get("refseq_category"),
        "release_date": asm_meta.get("release_date"),
        "bioproject": asm_meta.get("bioproject"),
        "total_bp": int(asm_meta.get("total_sequence_length") or 0),
        "scaffold_n50": int(asm_meta.get("scaffold_n50") or 0),
        "annotation_name": asm_meta.get("annotation_name"),
        "annotation_provider": asm_meta.get("annotation_provider"),
        "annotation_release_date": asm_meta.get("annotation_release_date"),
        "annotation_report_url": asm_meta.get("annotation_report_url"),
        "gene_count": len(gene_rows),
        "biotypes": dict(sorted(biotype_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        "protein_count": len(protein_rows),
        "protein_coding_genes": biotype_counts.get("protein_coding", 0),
        "isoform_count": max(0, len(protein_rows) - biotype_counts.get("protein_coding", 0)),
        "named_protein_count": named_count,
        "hypothetical_protein_count": hypo_count,
        "effector_annotated_count": effector_count,
        "genes_with_go": genes_with_go,
        "proteins_with_go": proteins_with_go,
        "go_term_assignments": go_term_assignments,
        "total_aa": total_aa,
        "mean_protein_aa": round(total_aa / len(protein_rows), 1) if protein_rows else 0.0,
        "example_protein": example_sha256,
        "shards": {
            "genes_path": f"./data/refseq/genes/{acc}.json.gz",
            "genes_bytes": genes_gz_bytes,
            "proteins_path": f"./data/refseq/proteins/{acc}.json.gz",
            "proteins_bytes": prots_gz_bytes,
            "protein_faa_path": f"./data/refseq/seqs/{acc}.faa.gz",
            "protein_faa_bytes": faa_gz_bytes,
        },
        "ftp_url": asm_meta.get("ftp_url"),
        "ftp_files": {
            key: {
                "filename": info["filename"],
                "bytes": info["bytes"],
                "md5": info["md5"],
                "url": info["url"],
            }
            for key, info in files.items()
        },
    }
    print(
        f"  OK {acc} ({species:32s}) | {len(gene_rows):6,} genes ({genes_with_go:5,} GO) | "
        f"{len(protein_rows):6,} prots ({named_count:5,} named, {effector_count:3d} eff) | "
        f"gz: genes={genes_gz_bytes/1e6:.2f}M prots={prots_gz_bytes/1e6:.2f}M faa={faa_gz_bytes/1e6:.2f}M",
        flush=True,
    )
    return summary


def main() -> int:
    meta_path = RAW_DIR / "metadata.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"Missing {meta_path}. Run scripts/download_refseq.py first.")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    genomes_by_acc = load_genomes_index()

    print(f"Building RefSeq static shards for {len(meta['assemblies'])} Oomycota assemblies...")
    t0 = time.monotonic()
    summaries: list[dict[str, Any]] = []
    for asm_meta in meta["assemblies"]:
        summaries.append(build_one(asm_meta, genomes_by_acc))

    # Sort: RefOomyceteGenomes references first, then Peronosporales -> Saprolegniales, species A-Z
    summaries.sort(key=lambda s: (0 if s["is_reference_genome"] else 1, s["order"], s["species"], s["refseq_accession"]))

    biotype_totals: Counter[str] = Counter()
    for s in summaries:
        biotype_totals.update(s["biotypes"])

    catalog = {
        "schema_version": "1.0.0",
        "source": "NCBI RefSeq FTP (taxon 4762, Oomycota)",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "checksum_spec": "SHA-256 hex (lowercase) of uppercase amino acid sequence with whitespace and trailing '*' removed.",
        "totals": {
            "assemblies": len(summaries),
            "species": len({s["species"] for s in summaries}),
            "genera": len({s["genus"] for s in summaries}),
            "orders": len({s["order"] for s in summaries if s["order"]}),
            "ref_core_matches": sum(1 for s in summaries if s["is_reference_genome"]),
            "genes": sum(s["gene_count"] for s in summaries),
            "protein_coding_genes": sum(s["protein_coding_genes"] for s in summaries),
            "proteins": sum(s["protein_count"] for s in summaries),
            "isoforms_extra": sum(s["isoform_count"] for s in summaries),
            "named_proteins": sum(s["named_protein_count"] for s in summaries),
            "hypothetical_proteins": sum(s["hypothetical_protein_count"] for s in summaries),
            "effector_annotated_proteins": sum(s["effector_annotated_count"] for s in summaries),
            "genes_with_go": sum(s["genes_with_go"] for s in summaries),
            "proteins_with_go": sum(s["proteins_with_go"] for s in summaries),
            "go_term_assignments": sum(s["go_term_assignments"] for s in summaries),
            "biotypes": dict(sorted(biotype_totals.items(), key=lambda kv: (-kv[1], kv[0]))),
            "genes_shards_bytes": sum(s["shards"]["genes_bytes"] for s in summaries),
            "proteins_shards_bytes": sum(s["shards"]["proteins_bytes"] for s in summaries),
            "protein_faa_bytes": sum(s["shards"]["protein_faa_bytes"] for s in summaries),
        },
        "assemblies": summaries,
    }

    CATALOG_OUT.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    SITE_REFSEQ_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(CATALOG_OUT, SITE_REFSEQ_DIR / "catalog.json")

    t = catalog["totals"]
    total_site_mb = (t["genes_shards_bytes"] + t["proteins_shards_bytes"] + t["protein_faa_bytes"]) / (1024 * 1024)
    print(
        f"\nBuilt in {time.monotonic() - t0:.1f}s -> {CATALOG_OUT}\n"
        f"  {t['assemblies']} assemblies | {t['genes']:,} genes | {t['proteins']:,} proteins | "
        f"{t['named_proteins']:,} named | {t['effector_annotated_proteins']:,} effector-annotated | "
        f"{t['genes_with_go']:,} GO-annotated genes ({t['go_term_assignments']:,} assignments)\n"
        f"  site/data/refseq total: {total_site_mb:.1f} MiB "
        f"(genes {t['genes_shards_bytes']/(1024*1024):.1f} MiB, "
        f"proteins {t['proteins_shards_bytes']/(1024*1024):.1f} MiB, "
        f"faa.gz {t['protein_faa_bytes']/(1024*1024):.1f} MiB)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
