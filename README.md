# OpenOomycetes

Tier 1 taxonomic genome portal for **Oomycota** (*water molds, downy mildews, white rusts, and Phytophthora*) within the [**OpenLifeAtlas**](https://github.com/openlifeatlas) federated portal ecosystem.

Static-first **Python + vanilla HTML/CSS/JS** with no Node.js / npm build step.

## Two-Pillar Living-Evidence Model

Adapted from [OpenPlantNLR](https://openplantnlr.org):

1. **RefOomyceteGenomes** (`data/ref_genomes.json`): Gold-standard representative assemblies starting with 8 seed species (*Phytophthora infestans*, *Hyaloperonospora arabidopsidis*, *Bremia lactucae*, *Peronospora effusa*, *Albugo laibachii*, *Pythium ultimum*, *Saprolegnia parasitica*, and *Aphanomyces euteiches*).
2. **OomyceteGenomeIndex** (`data/literature.json`): Peer-reviewed genome and comparative genomics publications linked to assembly accessions, updates, and errata notes.

## Taxonomy, Expanded Catalog & OpenLifeAtlas Manifest

- **Genome catalog (`data/genomes.tsv` + `data/sources.json`)**: Synced via `scripts/import_expanded_catalog.py` from `Oomycete_genomes_expanded_2026-12-24.html` — **745 public nuclear assemblies** across **261 species-level taxa** and **24 genera** (`708` GenBank, `1` ENA, `+36` from seven repository collections; `357` with gene models or predicted proteins).
- **NCBI RefSeq Genes & Proteins (`data/refseq_catalog.json` + `site/data/refseq/`)**: Synced via `scripts/download_refseq.py` (MD5-verified NCBI RefSeq FTP) and `scripts/build_refseq_data.py` — **11 RefSeq Oomycota nuclear assemblies** (`GCF_*`) totaling **204,068 genes** (`199,719` protein-coding, `101,346` GO-annotated with `377,267` GO assignments) and **219,710 proteins** (`48,394` named, `2,074` effector-annotated) with precomputed lowercase hex SHA-256 checksums, molecular weights, and compressed `protein.faa.gz` sequences for the in-browser FASTA viewer. Raw downloads (`gff3`, `cds`, `rna`, `protein`, `feature_table`, `gaf`) stay under gitignored `data/refseq_raw/`.
- **Assembly QC & Completeness (`data/assembly_qc_stage1.tsv` + `data/assembly_qc_stage2.tsv`)**: Stage 1 (`compleasm 0.2.10`, `stramenopiles_odb10`, `n=100`) covers **743 / 745** assemblies (`261 / 261` species; **174 Tier A**, **486 Tier B**, **40 Tier C high-dup**, **43 Tier D incomplete**; 2 upstream server outages pending). Stage 2 (`oomycota_odb12`, `n=3,463`) covers **8 / 8 `RefOomyceteGenomes`** via `scripts/run_stage2_ref.py`.
- **`data/clades.json`** aligns with modern phylogenomics and Wikipedia/Wikidata consensus under `TSAR -> SAR -> Stramenopiles -> Oomycota` covering 7 orders: *Peronosporales*, *Pythiales*, *Albuginales*, *Saprolegniales*, *Leptomitales* (0 public assemblies in snapshot), *Lagenidiales*, and *Haptoglossales* (*Haptoglossa zoospora*, ENA `GCA_981363095.1`).
- **`wikidata_qid`** serves as a peer taxonomic identifier alongside optional **`ncbi_taxid`** (retained strictly for INSDC `GCA_`/`GCF_` assembly linking).
- **Note on Wikidata QID**: Oomycota maps to **`Q223597`** (matching `OpenLifeAtlas/tree.json`); `Q19036` refers to an unrelated item (2012 Korean Grand Prix) and is intentionally replaced with `Q223597`.
- **`manifest.json`** conforms to OpenLifeAtlas Manifest Schema `v1.0.0` (retaining `schema_version`, `atlas_id`, `title`, `taxonomy`, and `identifiers_supported` alongside OpenOomycetes portal metadata) and is copied to `site/manifest.json` during builds so OpenLifeAtlas can poll it directly on GitHub Pages.

## Tier 2 Outgoing Bridges

Species and reference entries include placeholder outgoing links to future/sister Tier 2 portals:
- **OpenEffectors** (child portal for secreted effector families: RxLR, CRN, CHXC, SSP)
- **OpenPlantNLR** (host resistance receptor pairings where known, e.g., `R3a`, `RPP1`, `WRR4`)

## Frontend & Imagery

- **Natural-history monograph theme (`Specimen`, Light Mode)**: Warm oat paper (`#f6f2ea`), ink (`#1b1814`), and ink blue (`#1d4a96`) pairing `Bodoni Moda`, `Plus Jakarta Sans`, and `IBM Plex Mono` with square `1px` rules and an editorial **`Overview`** landing page (biology & "not fungi" comparison table, inline SVG TSAR/Stramenopiles cladogram, 7-order index cards, living-evidence ecosystem band) leading into **`Genomes`** (`RefOomyceteGenomes` | `All Assemblies`), **`Genes`**, **`Proteins`**, **`Literature`**, and **`Clade tree`**.
- **Public-domain & CC0 plates**: 9 Wikimedia Commons botanical plates, engravings, Haeckel prints, and field photos are hosted locally under `site/assets/images/` with full provenance and licenses in `site/assets/images/CREDITS.json`.

## Local Build & Preview

```bash
python3 scripts/import_expanded_catalog.py   # refresh data/genomes.tsv from the HTML snapshot
python3 scripts/download_refseq.py           # download MD5-verified NCBI RefSeq Oomycota packages
python3 scripts/build_refseq_data.py         # build data/refseq_catalog.json & site/data/refseq/ shards
python3 scripts/update_manifest.py && python3 scripts/build_site.py
python3 -m http.server 8766 -d site
```

Then open `http://localhost:8766` in a browser. Supported URL query parameters match `manifest.json`'s `urls.search_template`:

- `?q={query}` — keyword, species, genus, order, accession, BioProject, QID, DOI, locus tag, GeneID, product, or GO filter
- `?taxid={taxid}` — optional NCBI TaxID filter
- `?checksum={checksum}` — protein SHA-256 checksum filter (routes to `Proteins` across all 11 RefSeq assemblies when no `tab` is set)
- `?tab=overview|ref|all|genes|proteins|lit|tree` — select portal view directly
- `?refseq={GCF_accession|all}` — select RefSeq assembly (or all 11) in `Genes` / `Proteins`
- `?biotype={biotype}` — filter RefSeq gene biotype in `Genes`
- `?clade={order}` — filter records by oomycete order
- `?genus={genus}&source={code}&level={level}&tier={tier}&annotated=1&unannotated=1&external=1` — facet filters for `All Assemblies`

To verify `manifest.json` counts without modifying files:

```bash
python3 scripts/update_manifest.py --check
```

## Licenses

- **Data & curated records**: `CC-BY-4.0`
- **Code & build scripts**: `MIT`
