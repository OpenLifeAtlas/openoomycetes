/* OpenOomycetes — Specimen monograph frontend (vanilla ES2020, no build step) */
(() => {
  "use strict";

  const state = {
    data: null,
    credits: [],
    refByAcc: new Map(),
    view: "overview",
    genomeSub: "ref",
    query: "",
    taxidFilter: "",
    checksumFilter: "",
    orderFilter: "all",
    statusFilter: "all",
    genusFilter: "all",
    tierFilter: "all",
    sourceFilter: "all",
    levelFilter: "all",
    sortBy: "default",
    annotatedOnly: false,
    unannotatedOnly: false,
    externalOnly: false,
    page: 1,
    pageSize: 50,
    expandedNodes: new Set(),
    lastFocused: null,
    lastFilteredAll: [],
    // RefSeq Genes & Proteins state
    refseqByAcc: new Map(),
    genesScope: "GCF_000142945.1",
    genesQuery: "",
    genesBiotype: "all",
    genesStrand: "all",
    genesSort: "locus",
    genesGoOnly: false,
    genesSymbolOnly: false,
    genesPage: 1,
    genesPageSize: 50,
    genesCache: new Map(),
    genesLoading: false,
    genesError: "",
    genesFiltered: [],
    proteinsScope: "GCF_000142945.1",
    proteinsQuery: "",
    proteinsClass: "all",
    proteinsLen: "all",
    proteinsSort: "acc",
    proteinsGoOnly: false,
    proteinsPage: 1,
    proteinsPageSize: 50,
    proteinsCache: new Map(),
    proteinsLoading: false,
    proteinsError: "",
    proteinsFiltered: [],
    seqCache: new Map(), // gcf -> Map<protein_acc, { header, seq }>
  };

  const EFFECTOR_RE = /\b(rxlr|crinkler|crn|elicitin|nep1|nlp|chxc|avr\w*|effector)\b/i;

  const BACKBONE_EXPAND = new Set([
    "eukaryota",
    "diphoda",
    "diaphoretickes",
    "tsar",
    "sar",
    "stramenopiles",
    "oomycota",
  ]);

  const TIER_META = {
    A_high_quality: { short: "Tier A", label: "Tier A · High quality", cls: "badge-tier-a" },
    B_usable_draft: { short: "Tier B", label: "Tier B · Usable draft", cls: "badge-tier-b" },
    C_high_dup: { short: "Tier C · dup", label: "Tier C · High dup (D≥20%)", cls: "badge-tier-c" },
    D_incomplete: { short: "Tier D · inc", label: "Tier D · Incomplete (C<90%)", cls: "badge-tier-d" },
    pending: { short: "Pending", label: "Pending download", cls: "badge-placeholder" },
  };

  const ORDER_BLURBS = {
    Peronosporales: "Hemibiotrophic Phytophthora species, obligate downy mildews, and estuarine Salisapiliaceae.",
    Pythiales: "Soil-borne damping-off pathogens, mycoparasites (Pythium, Globisporangium), and Phytopythium.",
    Saprolegniales: "Freshwater water molds, fish/crayfish parasites (Saprolegnia), and legume root-rot pathogens (Aphanomyces).",
    Albuginales: "Obligate biotrophic white blister rusts (Albugo) with compact genomes infecting Brassicaceae and allies.",
    Lagenidiales: "Holocarpic and eucarpic parasites of algae, invertebrates, and mammals (Lagenidium, Paralagenidium).",
    Haptoglossales: "Early-diverging obligate endoparasites of nematodes and rotifers represented in ENA by Haptoglossa zoospora.",
    Leptomitales: "Aquatic saprotrophs with constricted hyphae; no public nuclear assemblies in the 2026-12-24 snapshot.",
  };

  function esc(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function norm(value) {
    return String(value ?? "").toLowerCase();
  }

  function isPlaceholder(str) {
    return /placeholder/i.test(String(str ?? ""));
  }

  function isExternalSource(code) {
    return code !== "GB" && code !== "ENA";
  }

  function fmtN50(bp) {
    if (bp == null) return "—";
    if (bp >= 1e6) return `${(bp / 1e6).toFixed(2)} Mb`;
    if (bp >= 1e3) return `${(bp / 1e3).toFixed(1)} kb`;
    return `${bp} bp`;
  }

  function tierBadge(tier) {
    const meta = TIER_META[tier] || TIER_META.pending;
    return `<span class="badge ${meta.cls}">${esc(meta.short)}</span>`;
  }

  function statusBadge(status, isPlaceholderFlag = false) {
    const parts = [];
    if (status === "human_verified") {
      parts.push(`<span class="badge badge-verified">Human-verified</span>`);
    } else if (status === "ai_extracted") {
      parts.push(`<span class="badge badge-ai">AI-extracted</span>`);
    } else if (status === "placeholder_seed") {
      parts.push(`<span class="badge badge-placeholder">Placeholder seed</span>`);
    } else if (status) {
      parts.push(`<span class="badge badge-placeholder">${esc(status)}</span>`);
    }
    if (isPlaceholderFlag && status !== "placeholder_seed") {
      parts.push(`<span class="badge badge-placeholder">Placeholder seed</span>`);
    }
    return parts.join(" ");
  }

  function safeExternalUrl(url) {
    if (!url || typeof url !== "string") return "";
    if (url.startsWith("https://") || url.startsWith("http://")) return url;
    return "";
  }

  function ncbiAssemblyUrl(accession) {
    if (!accession || isPlaceholder(accession) || !accession.startsWith("GCA_")) return "";
    return `https://www.ncbi.nlm.nih.gov/datasets/genome/${encodeURIComponent(accession)}/`;
  }

  function doiUrl(doi) {
    if (!doi || isPlaceholder(doi)) return "";
    return `https://doi.org/${encodeURIComponent(doi)}`;
  }

  function openEffectorsUrl(species) {
    return `https://openlifeatlas.github.io/openeffectors/?q=${encodeURIComponent(species)}`;
  }

  function fmtCompactCount(n) {
    if (n == null) return "0";
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
    return String(n);
  }

  function fmtBp(bp) {
    if (bp == null || bp === 0) return "—";
    if (bp >= 1e6) return `${(bp / 1e6).toFixed(2)} Mb`;
    if (bp >= 1e3) return `${(bp / 1e3).toFixed(2)} kb`;
    return `${bp.toLocaleString()} bp`;
  }

  function fmtBytes(bytes) {
    if (!bytes) return "";
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  }

  function wrapFasta(seq, width = 60) {
    const out = [];
    for (let i = 0; i < seq.length; i += width) out.push(seq.slice(i, i + width));
    return out.join("\n");
  }

  function ncbiGeneUrl(geneId) {
    if (!geneId) return "";
    return `https://www.ncbi.nlm.nih.gov/gene/${encodeURIComponent(geneId)}`;
  }

  function ncbiProteinUrl(acc) {
    if (!acc) return "";
    return `https://www.ncbi.nlm.nih.gov/protein/${encodeURIComponent(acc)}`;
  }

  function ncbiIpgUrl(acc) {
    if (!acc) return "";
    return `https://www.ncbi.nlm.nih.gov/ipg/?term=${encodeURIComponent(acc)}`;
  }

  function ncbiRefseqAssemblyUrl(acc) {
    if (!acc || !acc.startsWith("GCF_")) return "";
    return `https://www.ncbi.nlm.nih.gov/datasets/genome/${encodeURIComponent(acc)}/`;
  }

  function quickGoUrl(goId) {
    return `https://www.ebi.ac.uk/QuickGO/term/${encodeURIComponent(goId)}`;
  }

  async function fetchMaybeGzText(url) {
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} while loading ${url}`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    const isGz = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
    if (isGz) {
      if (typeof DecompressionStream !== "function") {
        throw new Error("Your browser lacks DecompressionStream('gzip') needed to read compressed RefSeq shards.");
      }
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
      return await new Response(stream).text();
    }
    return new TextDecoder("utf-8").decode(buf);
  }

  function copyText(text, btn, doneLabel = "Copied") {
    const orig = btn ? btn.textContent : "";
    const finish = () => {
      if (btn) {
        btn.textContent = doneLabel;
        setTimeout(() => { btn.textContent = orig; }, 1400);
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(finish).catch(() => {
        fallbackCopy(text);
        finish();
      });
    } else {
      fallbackCopy(text);
      finish();
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (_) {}
    ta.remove();
  }

  function readUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const q = (params.get("q") || "").trim();
    const taxid = (params.get("taxid") || "").trim();
    const checksum = (params.get("checksum") || "").trim();
    const tab = (params.get("tab") || "").trim();
    const clade = (params.get("clade") || "").trim();
    const genus = (params.get("genus") || "").trim();
    const tier = (params.get("tier") || "").trim();
    const source = (params.get("source") || "").trim();
    const level = (params.get("level") || "").trim();
    const sort = (params.get("sort") || "").trim();
    const refseq = (params.get("refseq") || "").trim();
    const biotype = (params.get("biotype") || "").trim();

    if (q) state.query = q;
    if (taxid) state.taxidFilter = taxid;
    if (checksum) state.checksumFilter = checksum;
    if (clade) state.orderFilter = clade;
    if (genus) state.genusFilter = genus;
    if (tier && TIER_META[tier]) state.tierFilter = tier;
    if (source) state.sourceFilter = source;
    if (level) state.levelFilter = level;
    if (sort) state.sortBy = sort;
    if (params.get("annotated") === "1") state.annotatedOnly = true;
    if (params.get("unannotated") === "1") state.unannotatedOnly = true;
    if (params.get("external") === "1") state.externalOnly = true;
    if (biotype) state.genesBiotype = biotype;

    if (tab === "overview") {
      state.view = "overview";
    } else if (tab === "genes") {
      state.view = "genes";
      if (q) state.genesQuery = q;
      if (refseq) state.genesScope = refseq;
    } else if (tab === "proteins") {
      state.view = "proteins";
      if (q) state.proteinsQuery = q;
      if (refseq) state.proteinsScope = refseq;
    } else if (tab === "ref") {
      state.view = "genomes";
      state.genomeSub = "ref";
    } else if (tab === "all" || tab === "genomes") {
      state.view = "genomes";
      state.genomeSub = "all";
    } else if (tab === "lit" || tab === "tree") {
      state.view = tab;
    } else if (checksum) {
      state.view = "proteins";
      state.proteinsScope = refseq || "all";
    } else if (q || taxid || clade || genus || tier || source || level) {
      // Federated search links from OpenLifeAtlas jump straight into Genomes.
      state.view = "genomes";
      state.genomeSub = "all";
    }
  }

  function syncUrlParams() {
    const params = new URLSearchParams();
    if (state.view === "genes") {
      params.set("tab", "genes");
      if (state.genesScope) params.set("refseq", state.genesScope);
      if (state.genesQuery) params.set("q", state.genesQuery);
      if (state.genesBiotype !== "all") params.set("biotype", state.genesBiotype);
    } else if (state.view === "proteins") {
      params.set("tab", "proteins");
      if (state.proteinsScope) params.set("refseq", state.proteinsScope);
      if (state.proteinsQuery) params.set("q", state.proteinsQuery);
      if (state.checksumFilter) params.set("checksum", state.checksumFilter);
    } else {
      if (state.query) params.set("q", state.query);
      if (state.taxidFilter) params.set("taxid", state.taxidFilter);
      if (state.checksumFilter) params.set("checksum", state.checksumFilter);
      if (state.orderFilter !== "all") params.set("clade", state.orderFilter);
      if (state.genusFilter !== "all") params.set("genus", state.genusFilter);
      if (state.tierFilter !== "all") params.set("tier", state.tierFilter);
      if (state.sourceFilter !== "all") params.set("source", state.sourceFilter);
      if (state.levelFilter !== "all") params.set("level", state.levelFilter);
      if (state.sortBy !== "default") params.set("sort", state.sortBy);
      if (state.annotatedOnly) params.set("annotated", "1");
      if (state.unannotatedOnly) params.set("unannotated", "1");
      if (state.externalOnly) params.set("external", "1");
      if (state.view === "genomes") {
        params.set("tab", state.genomeSub === "all" ? "all" : "ref");
      } else if (state.view !== "overview") {
        params.set("tab", state.view);
      }
    }
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    try {
      window.history.replaceState(null, "", next);
    } catch (_) {
      // Ignore SecurityError when opened directly via file:// in strict browsers.
    }
  }

  function resetGenomeFilters() {
    state.query = "";
    state.taxidFilter = "";
    state.checksumFilter = "";
    state.orderFilter = "all";
    state.statusFilter = "all";
    state.genusFilter = "all";
    state.tierFilter = "all";
    state.sourceFilter = "all";
    state.levelFilter = "all";
    state.sortBy = "default";
    state.annotatedOnly = false;
    state.unannotatedOnly = false;
    state.externalOnly = false;
    state.page = 1;
  }

  function matchesQuery(haystack, q) {
    if (!q) return true;
    const tokens = norm(q).split(/\s+/).filter(Boolean);
    const text = norm(haystack);
    return tokens.every((tok) => text.includes(tok));
  }

  function matchesTaxid(itemTaxids, taxidFilter) {
    if (!taxidFilter) return true;
    return itemTaxids.some((t) => String(t ?? "") === taxidFilter);
  }

  function matchesChecksum(itemChecksums, checksumFilter) {
    if (!checksumFilter) return true;
    const target = norm(checksumFilter);
    return itemChecksums.some((c) => norm(c).includes(target));
  }

  function filterRefRows() {
    return state.data.ref_genomes.filter((ref) => {
      const asm = state.data.assemblies.find((a) => a.insdc_accession === ref.insdc_accession) || null;
      if (state.orderFilter !== "all" && ref.order !== state.orderFilter) return false;
      if (state.statusFilter !== "all" && ref.curation_status !== state.statusFilter) return false;
      const taxids = [ref.ncbi_taxid, ref.ncbi_taxid_strain, asm?.ncbi_taxid_species, asm?.ncbi_taxid_strain].filter((v) => v != null);
      if (!matchesTaxid(taxids, state.taxidFilter)) return false;
      const checksums = [ref.sha256_protein_example, asm?.sha256_protein_example].filter(Boolean);
      if (!matchesChecksum(checksums, state.checksumFilter)) return false;
      const bridges = ref.tier2_bridges
        ? Object.values(ref.tier2_bridges).map((b) => `${b.portal} ${b.label} ${(b.highlights || []).join(" ")}`).join(" ")
        : "";
      const haystack = [
        ref.species, ref.species_alias, ref.common_name, ref.strain_isolate, ref.order, ref.family,
        ref.wikidata_qid, taxids.join(" "), ref.insdc_accession, ref.triage_tier, asm?.bioproject,
        ref.assembly_level, ref.lifestyle, (ref.primary_hosts || []).join(" "),
        ref.reference_paper_doi, ref.uniprot_proteome, ref.selection_rationale, bridges,
      ].join(" ");
      return matchesQuery(haystack, state.query);
    });
  }

  function filterAllAssemblies() {
    const filtered = state.data.assemblies.filter((asm) => {
      if (state.orderFilter !== "all" && asm.order !== state.orderFilter) return false;
      if (state.genusFilter !== "all" && asm.genus !== state.genusFilter) return false;
      if (state.tierFilter !== "all" && asm.triage_tier !== state.tierFilter) return false;
      if (state.sourceFilter !== "all" && asm.assembly_source !== state.sourceFilter) return false;
      const lvl = asm.assembly_level || "Unreported";
      if (state.levelFilter !== "all" && lvl !== state.levelFilter) return false;
      if (state.annotatedOnly && !asm.has_annotation) return false;
      if (state.unannotatedOnly && asm.has_annotation) return false;
      if (state.externalOnly && !isExternalSource(asm.assembly_source)) return false;
      const taxids = [asm.ncbi_taxid_species, asm.ncbi_taxid_strain].filter((v) => v != null);
      if (!matchesTaxid(taxids, state.taxidFilter)) return false;
      const checksums = [asm.sha256_protein_example].filter(Boolean);
      if (!matchesChecksum(checksums, state.checksumFilter)) return false;
      const haystack = [
        asm.species, asm.genus, asm.order, asm.family, asm.strain_isolate, asm.insdc_accession,
        asm.assembly_source, asm.assembly_source_label, asm.annotation_source_label, asm.evidence,
        asm.assembly_level, asm.bioproject, asm.wikidata_qid, asm.doi, asm.triage_tier, taxids.join(" "),
        asm.notes, asm.is_reference ? "reference RefOomyceteGenomes" : "",
        asm.openeffectors_query ? "OpenEffectors" : "", asm.openplantnlr_query ? "OpenPlantNLR" : "",
      ].join(" ");
      return matchesQuery(haystack, state.query);
    });

    if (state.sortBy === "n50_desc") return [...filtered].sort((a, b) => (b.qc_stage1?.n50 ?? -1) - (a.qc_stage1?.n50 ?? -1));
    if (state.sortBy === "c_asc") return [...filtered].sort((a, b) => (a.qc_stage1?.C ?? 999) - (b.qc_stage1?.C ?? 999));
    if (state.sortBy === "d_desc") return [...filtered].sort((a, b) => (b.qc_stage1?.D ?? -1) - (a.qc_stage1?.D ?? -1));
    if (state.sortBy === "size_desc") return [...filtered].sort((a, b) => (b.qc_stage1?.total_bp ?? -1) - (a.qc_stage1?.total_bp ?? -1));
    if (state.sortBy === "size_asc") return [...filtered].sort((a, b) => (a.qc_stage1?.total_bp ?? 1e15) - (b.qc_stage1?.total_bp ?? 1e15));
    return filtered;
  }

  function renderOverview() {
    const c = state.data.counts;
    const pctAnn = c.assemblies ? ((100 * c.annotated_assemblies) / c.assemblies).toFixed(1) : "0.0";

    document.getElementById("ov-assemblies").textContent = (c.assemblies ?? 0).toLocaleString();
    document.getElementById("ov-species").textContent = (c.species ?? 0).toLocaleString();
    document.getElementById("ov-annotated").textContent = (c.annotated_assemblies ?? 0).toLocaleString();
    document.getElementById("ov-tier-a").textContent = (c.qc_tier_a ?? 0).toLocaleString();

    document.getElementById("hl-total").textContent = (c.assemblies ?? 0).toLocaleString();
    document.getElementById("hl-tiera").textContent = (c.qc_tier_a ?? 0).toLocaleString();
    document.getElementById("hl-ann").textContent = `${pctAnn}%`;
    document.getElementById("hl-odb12").textContent = `${c.qc_stage2_scored ?? 0}/${c.reference_genomes ?? 8}`;

    document.getElementById("hero-open-all").textContent = `Explore ${(c.assemblies ?? 0).toLocaleString()} genomes`;
    document.getElementById("hero-open-ref").textContent = `RefOomyceteGenomes (${c.reference_genomes ?? 8})`;

    document.getElementById("ink-count-ref").textContent = c.reference_genomes ?? 8;
    document.getElementById("ink-count-all").textContent = (c.assemblies ?? 0).toLocaleString();
    const rt = state.data.refseq?.totals || {};
    const inkGenes = document.getElementById("ink-count-genes");
    const inkProts = document.getElementById("ink-count-proteins");
    if (inkGenes) inkGenes.textContent = (rt.genes ?? 0).toLocaleString();
    if (inkProts) inkProts.textContent = (rt.proteins ?? 0).toLocaleString();
    document.getElementById("ink-count-lit").textContent = c.literature_papers ?? 0;

    // Order cards computed live from clade tree stats.
    const orderStats = new Map();
    function walk(node) {
      if (node.rank === "order") orderStats.set(node.clade_name, node);
      (node.children || []).forEach(walk);
    }
    walk(state.data.clades.root);

    const grid = document.getElementById("orders-grid");
    grid.innerHTML = (state.data.orders || [])
      .map((name) => {
        const node = orderStats.get(name) || { stats: {} };
        const st = node.stats || {};
        const qid = node.wikidata_qid ? ` · ${node.wikidata_qid}` : "";
        const asm = st.assemblies ?? 0;
        const ann = st.annotated ?? 0;
        const ta = st.tier_a ?? 0;
        const metaText = asm > 0 ? `${ta} Tier A · ${ann}/${asm} annotated` : "0 public assemblies yet";
        const action = asm > 0
          ? `<button type="button" class="highlight-action" style="margin:0;" data-open-order="${esc(name)}">View ${asm}</button>`
          : `<button type="button" class="highlight-action" style="margin:0;" data-open-view="tree">See tree</button>`;
        return `<article class="order-card">
          <div>
            <div class="order-card-head">
              <h3>${esc(name)}</h3>
              <span class="order-card-count">${asm} asm</span>
            </div>
            <p>${esc(ORDER_BLURBS[name] || node.summary || "")}</p>
          </div>
          <div class="order-card-meta">
            <span>${esc(metaText)}${esc(qid)}</span>
            ${action}
          </div>
        </article>`;
      })
      .join("");

    grid.querySelectorAll("[data-open-order]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetGenomeFilters();
        state.orderFilter = btn.getAttribute("data-open-order");
        state.view = "genomes";
        state.genomeSub = "all";
        renderAll();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    // Credits list loaded from ./assets/images/CREDITS.json
    const cl = document.getElementById("credits-list");
    if (state.credits.length) {
      cl.innerHTML = state.credits
        .map((c) => {
          const cleanTitle = c.commons_title.replace(/^File:/, "").replace(/\.[^.]+$/, "");
          const artist = c.artist && c.artist !== "signature illegible" ? ` — ${c.artist}` : "";
          return `<li><a href="${esc(safeExternalUrl(c.commons_url))}" target="_blank" rel="noopener noreferrer">${esc(cleanTitle)}</a> (${esc(c.license)})${esc(artist)}</li>`;
        })
        .join("");
    }
  }

  function renderHeaderFooter() {
    const ms = state.data.manifest_summary;
    const c = state.data.counts;
    const rt = state.data.refseq?.totals || {};
    document.getElementById("nav-count-genomes").textContent = c.assemblies ?? 0;
    const genesCnt = document.getElementById("nav-count-genes");
    const protsCnt = document.getElementById("nav-count-proteins");
    if (genesCnt) {
      genesCnt.textContent = fmtCompactCount(rt.genes ?? 0);
      genesCnt.title = `${(rt.genes ?? 0).toLocaleString()} RefSeq genes across ${rt.assemblies ?? 0} assemblies`;
    }
    if (protsCnt) {
      protsCnt.textContent = fmtCompactCount(rt.proteins ?? 0);
      protsCnt.title = `${(rt.proteins ?? 0).toLocaleString()} RefSeq proteins across ${rt.assemblies ?? 0} assemblies`;
    }
    document.getElementById("nav-count-lit").textContent = c.literature_papers ?? 0;
    document.getElementById("nav-count-tree").textContent = c.clade_orders ?? 7;

    document.getElementById("footer-schema").textContent = `v${state.data.schema_version}`;
    document.getElementById("footer-version").textContent = ms.version || "—";
    document.getElementById("footer-updated").textContent = ms.updated_at || "—";
    document.getElementById("footer-licenses").textContent = `Data ${ms.license_data} / Code ${ms.license_code}`;
  }

  function populateFacetDropdowns() {
    document.getElementById("genus-filter").innerHTML =
      `<option value="all">All genera (${state.data.genera_summary.length})</option>` +
      state.data.genera_summary.map((g) => `<option value="${esc(g.genus)}">${esc(g.genus)} (${g.assemblies})</option>`).join("");

    const tc = state.data.tier_counts || {};
    document.getElementById("tier-filter").innerHTML =
      `<option value="all">All tiers</option>` +
      Object.entries(TIER_META)
        .map(([key, meta]) => `<option value="${esc(key)}">${esc(meta.label)} (${tc[key] ?? 0})</option>`)
        .join("");

    const srcDict = state.data.sources?.sources || {};
    document.getElementById("source-filter").innerHTML =
      `<option value="all">All archives</option>` +
      Object.entries(state.data.source_counts || {})
        .map(([code, cnt]) => `<option value="${esc(code)}">${esc(srcDict[code]?.label || code)} (${cnt})</option>`)
        .join("");

    document.getElementById("level-filter").innerHTML =
      `<option value="all">All levels</option>` +
      Object.entries(state.data.level_counts || {})
        .map(([lvl, cnt]) => `<option value="${esc(lvl)}">${esc(lvl)} (${cnt})</option>`)
        .join("");
  }

  function renderOrderFilters() {
    const orders = ["all", ...(state.data.orders || [])];
    document.getElementById("order-filters").innerHTML = orders
      .map((order) => {
        const label = order === "all" ? "All orders" : order;
        const active = state.orderFilter === order ? " active" : "";
        return `<button type="button" class="order-chip${active}" data-order="${esc(order)}" aria-pressed="${state.orderFilter === order}">${esc(label)}</button>`;
      })
      .join("");
  }

  function renderTriageStrip() {
    const tc = state.data.tier_counts || {};
    const entries = [
      ["all", "All", state.data.assemblies.length],
      ["A_high_quality", "Tier A · High quality", tc.A_high_quality ?? 0],
      ["B_usable_draft", "Tier B · Usable draft", tc.B_usable_draft ?? 0],
      ["C_high_dup", "Tier C · High dup", tc.C_high_dup ?? 0],
      ["D_incomplete", "Tier D · Incomplete", tc.D_incomplete ?? 0],
      ["pending", "Pending", tc.pending ?? 0],
    ];
    document.getElementById("triage-strip").innerHTML = entries
      .map(
        ([key, label, count]) =>
          `<button type="button" class="triage-pill${state.tierFilter === key ? " active" : ""}" data-tier-pill="${esc(key)}"><span>${esc(label)}</span><strong>${count}</strong></button>`
      )
      .join("");
  }

  function renderRefTable(rows) {
    const tbody = document.getElementById("ref-tbody");
    const empty = document.getElementById("ref-empty");
    const s2Count = rows.filter((r) => r.qc_stage2).length;
    document.getElementById("ref-summary").textContent =
      `Showing ${rows.length} of ${state.data.ref_genomes.length} references (8/8 Stage 1 stramenopiles_odb10; ${s2Count}/${rows.length} Stage 2 oomycota_odb12).`;

    if (!rows.length) {
      tbody.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    tbody.innerHTML = rows
      .map((ref, idx) => {
        const acc = ref.insdc_accession;
        const q1 = ref.qc_stage1;
        const q2 = ref.qc_stage2;
        const bridges = [];
        if (ref.tier2_bridges?.openeffectors) {
          bridges.push(`<a class="bridge-chip" href="${esc(safeExternalUrl(ref.tier2_bridges.openeffectors.url))}" target="_blank" rel="noopener noreferrer">OpenEffectors</a>`);
        }
        if (ref.tier2_bridges?.openplantnlr) {
          bridges.push(`<a class="bridge-chip" href="${esc(safeExternalUrl(ref.tier2_bridges.openplantnlr.url))}" target="_blank" rel="noopener noreferrer">OpenPlantNLR</a>`);
        }
        const idLines = [
          ref.wikidata_qid
            ? `<a href="https://www.wikidata.org/wiki/${esc(ref.wikidata_qid)}" target="_blank" rel="noopener noreferrer">${esc(ref.wikidata_qid)}</a>`
            : `<span class="opt-note">QID pending</span>`,
          ref.ncbi_taxid != null ? `<span>taxid:${esc(ref.ncbi_taxid)}</span>` : `<span class="opt-note">taxid: omitted</span>`,
        ];
        const sizeCell = q1
          ? `<span class="mono">${(q1.total_bp / 1e6).toFixed(1)} Mb</span><span class="cell-sub mono">N50 ${fmtN50(q1.n50)} · ${q1.n_pct.toFixed(1)}% N</span>`
          : `<span class="mono">${ref.genome_size_mb != null ? `${ref.genome_size_mb.toFixed(1)} Mb` : "—"}</span>`;
        const buscoCell = q1
          ? `<div class="badge-stack" style="margin-bottom:3px;">${tierBadge(ref.triage_tier)}</div>` +
            `<span class="busco-line">10: S${q1.S.toFixed(0)} D${q1.D.toFixed(0)} M${q1.M.toFixed(0)}</span>` +
            (q2 ? `<span class="busco-s2">12: S${q2.S.toFixed(1)} D${q2.D.toFixed(1)} M${q2.M.toFixed(1)}</span>` : `<span class="cell-sub">odb12 queued</span>`)
          : `<span class="cell-sub">Pending</span>`;

        const aliasNote = ref.species_alias ? ` · syn. ${ref.species_alias}` : "";
        return `<tr data-ref-idx="${idx}">
          <td><button type="button" class="species-btn">${esc(ref.species)}</button><span class="cell-sub">${esc(ref.strain_isolate)}${esc(aliasNote)}</span></td>
          <td><span class="badge badge-order">${esc(ref.order)}</span></td>
          <td><a class="mono" href="${esc(ncbiAssemblyUrl(acc))}" target="_blank" rel="noopener noreferrer">${esc(acc)}</a><span class="cell-sub">${esc(ref.assembly_level)}</span></td>
          <td class="num">${sizeCell}</td>
          <td>${buscoCell}</td>
          <td><div class="id-stack">${idLines.join("")}</div></td>
          <td><div class="badge-stack">${statusBadge(ref.curation_status)}</div></td>
          <td><div class="bridge-links">${bridges.join("") || `<span class="cell-sub">—</span>`}</div></td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-ref-idx]").forEach((tr) => {
      tr.addEventListener("click", (evt) => {
        if (evt.target.closest("a")) return;
        const ref = rows[Number(tr.getAttribute("data-ref-idx"))];
        const asm = state.data.assemblies.find((a) => a.insdc_accession === ref.insdc_accession) || null;
        openAssemblyDrawer(asm, ref, evt.target);
      });
    });
  }

  function renderAllAssembliesTable(rows) {
    state.lastFilteredAll = rows;
    const tbody = document.getElementById("all-tbody");
    const empty = document.getElementById("all-empty");
    const pagBar = document.getElementById("all-pagination");
    const speciesSet = new Set(rows.map((r) => r.species));
    const annCount = rows.filter((r) => r.has_annotation).length;
    const tierACount = rows.filter((r) => r.triage_tier === "A_high_quality").length;
    document.getElementById("all-summary").textContent =
      `Showing ${rows.length.toLocaleString()} of ${state.data.assemblies.length.toLocaleString()} nuclear assemblies (${speciesSet.size} species, ${tierACount} Tier A, ${annCount} annotated).`;

    if (!rows.length) {
      tbody.innerHTML = "";
      empty.hidden = false;
      pagBar.hidden = true;
      return;
    }
    empty.hidden = true;

    const totalPages = Math.max(1, Math.ceil(rows.length / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;
    const start = (state.page - 1) * state.pageSize;
    const slice = rows.slice(start, start + state.pageSize);

    tbody.innerHTML = slice
      .map((asm, i) => {
        const idx = start + i;
        const accUrl = safeExternalUrl(asm.assembly_url) || ncbiAssemblyUrl(asm.insdc_accession);
        const accHtml = accUrl
          ? `<a class="mono" href="${esc(accUrl)}" target="_blank" rel="noopener noreferrer">${esc(asm.insdc_accession)}</a>`
          : `<span class="mono">${esc(asm.insdc_accession)}</span>`;
        const q1 = asm.qc_stage1;
        const q2 = asm.qc_stage2;
        const sizeCell = q1
          ? `<span class="mono">${(q1.total_bp / 1e6).toFixed(1)} Mb</span><span class="cell-sub mono">N50 ${fmtN50(q1.n50)} · ${q1.n_pct.toFixed(1)}% N</span>`
          : `<span class="cell-sub">Pending</span>`;
        const qcCell = q1
          ? `<div class="badge-stack" style="margin-bottom:3px;">${tierBadge(asm.triage_tier)}</div>` +
            `<span class="busco-line">C:${q1.C.toFixed(0)}% [S:${q1.S.toFixed(0)} D:${q1.D.toFixed(0)} M:${q1.M.toFixed(0)}]</span>` +
            (q2 ? `<span class="busco-s2">odb12 C:${q2.C.toFixed(1)}%</span>` : "")
          : tierBadge("pending");
        const srcClass = isExternalSource(asm.assembly_source) ? "badge-ext" : "badge-insdc";
        const srcBadge = `<span class="badge ${srcClass}">${esc(asm.assembly_source_label || asm.assembly_source)}</span><span class="cell-sub">${esc(asm.assembly_level || "Unreported")}</span>`;
        let annHtml = `<span class="cell-sub">—</span>`;
        if (asm.has_annotation) {
          const annUrl = safeExternalUrl(asm.annotation_url);
          const lbl = asm.annotation_source_label || asm.annotation_source;
          annHtml = annUrl ? `<a href="${esc(annUrl)}" target="_blank" rel="noopener noreferrer">${esc(lbl)}</a>` : `<span>${esc(lbl)}</span>`;
        }
        const refChip = asm.is_reference ? ` <span class="badge badge-verified">Ref</span>` : "";

        return `<tr data-all-idx="${idx}">
          <td><button type="button" class="species-btn">${esc(asm.species)}</button>${refChip}<span class="cell-sub">${esc(asm.strain_isolate || "—")}</span></td>
          <td><span class="badge badge-order">${esc(asm.order)}</span><span class="cell-sub italic">${esc(asm.genus)}</span></td>
          <td>${accHtml}${asm.bioproject ? `<span class="cell-sub mono">${esc(asm.bioproject)}</span>` : ""}</td>
          <td class="num">${sizeCell}</td>
          <td>${qcCell}</td>
          <td>${srcBadge}</td>
          <td>${annHtml}</td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-all-idx]").forEach((tr) => {
      tr.addEventListener("click", (evt) => {
        if (evt.target.closest("a")) return;
        const asm = rows[Number(tr.getAttribute("data-all-idx"))];
        openAssemblyDrawer(asm, state.refByAcc.get(asm.insdc_accession) || null, evt.target);
      });
    });

    pagBar.hidden = rows.length <= state.pageSize;
    document.getElementById("pagination-info").textContent = `Rows ${start + 1}–${Math.min(start + state.pageSize, rows.length)} of ${rows.length} (page ${state.page} of ${totalPages})`;
    document.getElementById("page-prev").disabled = state.page <= 1;
    document.getElementById("page-next").disabled = state.page >= totalPages;
  }

  function renderLiterature(items) {
    const list = document.getElementById("lit-list");
    const empty = document.getElementById("lit-empty");
    const errataTotal = items.reduce((sum, item) => sum + (item.updates_and_errata?.length || 0), 0);
    document.getElementById("lit-summary").textContent =
      `Showing ${items.length} of ${state.data.literature.length} peer-reviewed papers (${errataTotal} tracked update/errata note${errataTotal === 1 ? "" : "s"}).`;
    if (!items.length) {
      list.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    list.innerHTML = items
      .map((item, idx) => {
        const updates = item.updates_and_errata || [];
        const errataBadge = updates.length ? `<span class="badge badge-errata">${updates.length} update${updates.length === 1 ? "" : "s"} / errata</span>` : "";
        const errataHtml = updates.length
          ? `<div class="errata-box">${updates.map((u) => `<div><strong>${esc(u.date)} (${esc(u.kind.replace(/_/g, " "))}):</strong> ${esc(u.note)}</div>`).join("")}</div>`
          : "";
        const doiLink = doiUrl(item.doi) ? `<a class="mono" href="${esc(doiUrl(item.doi))}" target="_blank" rel="noopener noreferrer">${esc(item.doi)}</a>` : `<span class="mono">${esc(item.doi)}</span>`;
        const accChips = (item.assembly_accessions || [])
          .map((acc) => {
            const url = ncbiAssemblyUrl(acc);
            return url ? `<a class="mono" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(acc)}</a>` : `<span class="mono">${esc(acc)}</span>`;
          })
          .join(", ");
        return `<article class="entry-row">
          <div class="entry-top"><div class="entry-badges"><span class="badge badge-order">${esc(item.order)}</span>${statusBadge(item.curation_status)}${errataBadge}</div><span class="entry-date">${esc(item.year)}</span></div>
          <button type="button" class="entry-title-btn" data-open-lit="${idx}">${esc(item.title)}</button>
          <p class="entry-meta">${esc(item.authors)} — <em>${esc(item.journal)}</em> ${esc(item.volume_pages || "")}</p>
          <p class="entry-summary">${esc(item.summary)}</p>
          ${errataHtml}
          <div class="entry-footer"><span class="species-tag">${esc((item.species || []).join(", "))}</span><span>DOI: ${doiLink}</span><span>Assembly: ${accChips || "—"}</span></div>
        </article>`;
      })
      .join("");
    list.querySelectorAll("[data-open-lit]").forEach((btn) => {
      btn.addEventListener("click", () => openLiteratureDrawer(items[Number(btn.getAttribute("data-open-lit"))], btn));
    });
  }

  function renderTreeNode(node) {
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const isExpanded = state.expandedNodes.has(node.id);
    const isOrder = node.rank === "order";
    const isGenus = node.rank === "genus";
    const isSpecies = node.rank === "species";
    const toggleHtml = hasChildren
      ? `<button type="button" class="tree-toggle" data-toggle-node="${esc(node.id)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? "Collapse" : "Expand"} ${esc(node.clade_name)}">${isExpanded ? "−" : "+"}</button>`
      : `<span class="tree-spacer" aria-hidden="true"></span>`;
    const nameHtml = isOrder
      ? `<button type="button" class="tree-name-btn tree-name" data-filter-order="${esc(node.clade_name)}">${esc(node.clade_name)}</button>`
      : isGenus
      ? `<button type="button" class="tree-name-btn tree-name is-species" data-filter-genus="${esc(node.clade_name)}">${esc(node.clade_name)}</button>`
      : isSpecies
      ? `<button type="button" class="tree-name-btn tree-name is-species" data-filter-species="${esc(node.clade_name)}">${esc(node.clade_name)}</button>`
      : `<span class="tree-name">${esc(node.clade_name)}</span>`;
    const idParts = [];
    if (node.wikidata_qid) idParts.push(`<a href="https://www.wikidata.org/wiki/${esc(node.wikidata_qid)}" target="_blank" rel="noopener noreferrer">${esc(node.wikidata_qid)}</a>`);
    if (node.ncbi_taxid != null) idParts.push(`<span>taxid:${esc(node.ncbi_taxid)}</span>`);
    else if (isOrder) idParts.push(`<span>taxid omitted</span>`);
    const stats = node.stats || {};
    const statParts = [`${stats.assemblies ?? 0} asm`];
    if (stats.tier_a) statParts.push(`${stats.tier_a} Tier A`);
    if (stats.species) statParts.push(`${stats.species} sp`);
    if (stats.annotated) statParts.push(`${stats.annotated} ann`);
    const supportBadge = node.support_status && node.support_status !== "consensus" ? `<span class="badge badge-placeholder">${esc(node.support_status.replace(/_/g, " "))}</span>` : "";
    const noteHtml = (isOrder || node.id === "oomycota") && node.summary ? `<p class="tree-note">${esc(node.summary)}</p>` : "";
    const childrenHtml = hasChildren && isExpanded ? `<ul class="tree-list" role="group">${node.children.map(renderTreeNode).join("")}</ul>` : "";
    return `<li role="treeitem" aria-expanded="${hasChildren ? String(isExpanded) : undefined}">
      <div class="tree-node-row">${toggleHtml}${nameHtml}<span class="tree-rank">${esc(node.rank.replace(/_/g, " "))}</span>${supportBadge}<span class="tree-ids">${idParts.join(" · ")}</span><span class="tree-stats">${esc(statParts.join(" · "))}</span></div>
      ${noteHtml}${childrenHtml}
    </li>`;
  }

  function renderTree() {
    const container = document.getElementById("clade-tree");
    container.innerHTML = `<ul class="tree-list">${renderTreeNode(state.data.clades.root)}</ul>`;
    document.getElementById("tree-basis").innerHTML =
      `<strong>Consensus basis:</strong><ul>${(state.data.clades.consensus_basis || []).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;

    container.querySelectorAll("[data-toggle-node]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-toggle-node");
        if (state.expandedNodes.has(id)) state.expandedNodes.delete(id);
        else state.expandedNodes.add(id);
        renderTree();
      });
    });
    container.querySelectorAll("[data-filter-order]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetGenomeFilters();
        state.orderFilter = btn.getAttribute("data-filter-order");
        state.view = "genomes";
        state.genomeSub = "all";
        renderAll();
      });
    });
    container.querySelectorAll("[data-filter-genus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetGenomeFilters();
        state.genusFilter = btn.getAttribute("data-filter-genus");
        state.view = "genomes";
        state.genomeSub = "all";
        renderAll();
      });
    });
    container.querySelectorAll("[data-filter-species]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetGenomeFilters();
        state.query = btn.getAttribute("data-filter-species");
        state.view = "genomes";
        state.genomeSub = "all";
        renderAll();
      });
    });
  }

  function collectAllNodeIds(node, acc = []) {
    if (node.children?.length) {
      acc.push(node.id);
      node.children.forEach((child) => collectAllNodeIds(child, acc));
    }
    return acc;
  }

  function openDrawer(kicker, title, bodyHtml, triggerEl) {
    state.lastFocused = triggerEl || document.activeElement;
    document.getElementById("drawer-kicker").textContent = kicker;
    document.getElementById("drawer-title").textContent = title;
    document.getElementById("drawer-body").innerHTML = bodyHtml;
    document.getElementById("drawer-backdrop").hidden = false;
    document.getElementById("detail-drawer").hidden = false;
    document.getElementById("drawer-close").focus();
  }

  function closeDrawer() {
    document.getElementById("drawer-backdrop").hidden = true;
    document.getElementById("detail-drawer").hidden = true;
    if (state.lastFocused && typeof state.lastFocused.focus === "function") state.lastFocused.focus();
  }

  function openAssemblyDrawer(asm, ref, triggerEl) {
    const species = ref?.species || asm.species;
    const strain = ref?.strain_isolate || asm?.strain_isolate || "—";
    const acc = ref?.insdc_accession || asm.insdc_accession;
    const qid = ref?.wikidata_qid || asm?.wikidata_qid;
    const taxid = ref?.ncbi_taxid ?? asm?.ncbi_taxid_species;
    const strainTaxid = ref?.ncbi_taxid_strain ?? asm?.ncbi_taxid_strain;
    const doi = ref?.reference_paper_doi || asm?.doi;
    const status = ref?.curation_status || asm?.curation_status;
    const accUrl = safeExternalUrl(asm?.assembly_url) || ncbiAssemblyUrl(acc);
    const annUrl = safeExternalUrl(asm?.annotation_url);
    const q1 = ref?.qc_stage1 || asm?.qc_stage1;
    const q2 = ref?.qc_stage2 || asm?.qc_stage2;
    const tier = ref?.triage_tier || asm?.triage_tier || "pending";

    const qcHtml = q1
      ? `<dl class="kv-list">
          <dt>Triage tier</dt><dd>${tierBadge(tier)}</dd>
          <dt>Stage 1 (n=100)</dt><dd class="mono">C:${q1.C.toFixed(1)}% [S:${q1.S.toFixed(1)} D:${q1.D.toFixed(1)} F:${q1.F.toFixed(1)} I:${q1.I.toFixed(1)} M:${q1.M.toFixed(1)}]</dd>
          ${q2 ? `<dt>Stage 2 (n=3,463)</dt><dd class="mono" style="color:var(--color-tier-a-fg);">C:${q2.C.toFixed(2)}% [S:${q2.S.toFixed(2)} D:${q2.D.toFixed(2)} F:${q2.F.toFixed(2)} I:${q2.I.toFixed(2)} M:${q2.M.toFixed(2)}]</dd>` : ""}
          <dt>Total length</dt><dd class="mono">${q1.total_bp.toLocaleString()} bp (${(q1.total_bp / 1e6).toFixed(2)} Mb)</dd>
          <dt>Scaffolds</dt><dd class="mono">${q1.scaffolds.toLocaleString()}</dd>
          <dt>N50 / L50</dt><dd class="mono">${fmtN50(q1.n50)} / ${q1.l50}</dd>
          <dt>N90</dt><dd class="mono">${fmtN50(q1.n90)}</dd>
          <dt>GC% / N% (gaps)</dt><dd class="mono">${q1.gc_pct.toFixed(2)}% / ${q1.n_pct.toFixed(3)}% (${q1.gap_count.toLocaleString()})</dd>
        </dl>`
      : `<p style="font-size:0.86rem;color:var(--color-muted);">Download pending (upstream server unavailable during Stage 1 run).</p>`;

    const bridges = [];
    if (ref?.tier2_bridges) {
      Object.values(ref.tier2_bridges).forEach((b) => {
        const hi = (b.highlights || []).map((h) => `<li>${esc(h)}</li>`).join("");
        bridges.push(`<div class="bridge-card"><div class="bridge-card-title"><span>${esc(b.portal)}</span><span class="badge badge-placeholder">${esc(b.status)} bridge</span></div><div><a href="${esc(safeExternalUrl(b.url))}" target="_blank" rel="noopener noreferrer">${esc(b.label)}</a></div>${hi ? `<ul>${hi}</ul>` : ""}</div>`);
      });
    } else if (asm) {
      bridges.push(`<div class="bridge-card"><div class="bridge-card-title"><span>OpenEffectors</span><span class="badge badge-placeholder">placeholder bridge</span></div><a href="${esc(openEffectorsUrl(asm.openeffectors_query || species))}" target="_blank" rel="noopener noreferrer">Query ${esc(species)} effectors</a></div>`);
    }

    const rsInfo = ref?.refseq || asm?.refseq;
    const refseqSectionHtml = rsInfo
      ? `<div class="drawer-section"><h3>RefSeq annotation &amp; sequences</h3>
          <dl class="kv-list">
            <dt>RefSeq assembly</dt><dd class="mono"><a href="${esc(ncbiRefseqAssemblyUrl(rsInfo.refseq_accession))}" target="_blank" rel="noopener noreferrer">${esc(rsInfo.refseq_accession)}</a></dd>
            <dt>Genes / Proteins</dt><dd class="mono">${(rsInfo.gene_count ?? 0).toLocaleString()} genes · ${(rsInfo.protein_count ?? 0).toLocaleString()} proteins</dd>
            <dt>GO / Effectors</dt><dd class="mono">${(rsInfo.genes_with_go ?? 0).toLocaleString()} GO-annotated genes · ${(rsInfo.effector_annotated_count ?? 0).toLocaleString()} effector-annotated</dd>
            ${rsInfo.annotation_release_date ? `<dt>RefSeq release</dt><dd class="mono">${esc(rsInfo.annotation_release_date)}</dd>` : ""}
            ${rsInfo.matched_genomes_tsv_note && rsInfo.matched_genomes_tsv_note !== "exact" ? `<dt>Version note</dt><dd>${esc(rsInfo.matched_genomes_tsv_note)}</dd>` : ""}
          </dl>
          <div class="drawer-actions-row">
            <button type="button" class="btn btn--secondary btn--sm" data-drawer-jump-genes="${esc(rsInfo.refseq_accession)}">Browse ${(rsInfo.gene_count ?? 0).toLocaleString()} genes</button>
            <button type="button" class="btn btn--secondary btn--sm" data-drawer-jump-proteins="${esc(rsInfo.refseq_accession)}">Browse ${(rsInfo.protein_count ?? 0).toLocaleString()} proteins</button>
          </div>
        </div>`
      : "";

    const html = `
      <div class="drawer-section"><div class="badge-stack">${tierBadge(tier)}${statusBadge(status)}<span class="badge badge-order">${esc(ref?.order || asm?.order)}</span><span class="badge badge-order">${esc(ref?.family || asm?.family)}</span>${asm?.assembly_source ? `<span class="badge ${isExternalSource(asm.assembly_source) ? "badge-ext" : "badge-insdc"}">${esc(asm.assembly_source_label || asm.assembly_source)}</span>` : ""}${rsInfo ? `<span class="badge badge-go">RefSeq</span>` : ""}</div></div>
      <div class="drawer-section"><h3>Assembly QC &amp; compleasm completeness</h3>${qcHtml}</div>
      ${refseqSectionHtml}
      <div class="drawer-section"><h3>Identifiers &amp; archive metadata</h3><dl class="kv-list">
        <dt>Accession / DOI / file</dt><dd class="mono">${accUrl ? `<a href="${esc(accUrl)}" target="_blank" rel="noopener noreferrer">${esc(acc)}</a>` : esc(acc)}</dd>
        <dt>Archive source</dt><dd>${esc(asm?.assembly_source_label || asm?.assembly_source || "—")}</dd>
        <dt>Gene models</dt><dd>${asm?.has_annotation ? `${annUrl ? `<a href="${esc(annUrl)}" target="_blank" rel="noopener noreferrer">${esc(asm.annotation_source_label || asm.annotation_source)}</a>` : esc(asm.annotation_source_label || asm.annotation_source)}${asm.evidence ? ` — ${esc(asm.evidence)}` : ""}` : "None reported in snapshot"}</dd>
        <dt>BioProject</dt><dd class="mono">${asm?.bioproject ? `<a href="https://www.ncbi.nlm.nih.gov/bioproject/${esc(asm.bioproject)}" target="_blank" rel="noopener noreferrer">${esc(asm.bioproject)}</a>` : "—"}</dd>
        <dt>Wikidata QID</dt><dd class="mono">${qid ? `<a href="https://www.wikidata.org/wiki/${esc(qid)}" target="_blank" rel="noopener noreferrer">${esc(qid)}</a>` : "Omitted / pending"}</dd>
        <dt>NCBI TaxID (opt.)</dt><dd class="mono">${taxid != null ? esc(taxid) : "Omitted"}${strainTaxid != null ? ` (strain: ${esc(strainTaxid)})` : ""}</dd>
        <dt>Assembly level</dt><dd>${esc(ref?.assembly_level || asm?.assembly_level || "Unreported")}</dd>
        ${doi ? `<dt>DOI</dt><dd class="mono">${doiUrl(doi) ? `<a href="${esc(doiUrl(doi))}" target="_blank" rel="noopener noreferrer">${esc(doi)}</a>` : esc(doi)}</dd>` : ""}
        ${ref?.uniprot_proteome ? `<dt>UniProt proteome</dt><dd class="mono">${esc(ref.uniprot_proteome)}</dd>` : ""}
      </dl></div>
      <div class="drawer-section"><h3>Tier 2 outgoing bridges</h3>${bridges.join("")}</div>
      ${ref?.sha256_note ? `<div class="drawer-section"><h3>Curator note</h3><p style="font-size:0.85rem;color:var(--color-ink-2);">${esc(ref.sha256_note)}</p></div>` : ""}
    `;
    openDrawer(ref ? "RefOomyceteGenomes record" : "Public assembly record", `${species} (${strain})`, html, triggerEl);
    const body = document.getElementById("drawer-body");
    body.querySelectorAll("[data-drawer-jump-genes]").forEach((btn) => {
      btn.addEventListener("click", () => {
        closeDrawer();
        openGenesFor(btn.getAttribute("data-drawer-jump-genes"), "");
      });
    });
    body.querySelectorAll("[data-drawer-jump-proteins]").forEach((btn) => {
      btn.addEventListener("click", () => {
        closeDrawer();
        openProteinsFor(btn.getAttribute("data-drawer-jump-proteins"), "");
      });
    });
  }

  function openLiteratureDrawer(item, triggerEl) {
    const updatesHtml = (item.updates_and_errata || []).length
      ? item.updates_and_errata.map((u) => `<div class="errata-box" style="margin:0 0 6px;"><strong>${esc(u.date)} (${esc(u.kind.replace(/_/g, " "))}):</strong> ${esc(u.note)}</div>`).join("")
      : `<p style="font-size:0.86rem;color:var(--color-muted);">No errata or assembly updates recorded.</p>`;
    const html = `
      <div class="drawer-section"><div class="badge-stack">${statusBadge(item.curation_status)}<span class="badge badge-order">${esc(item.order)}</span></div></div>
      <div class="drawer-section"><h3>Citation &amp; identifiers</h3><dl class="kv-list">
        <dt>Authors</dt><dd>${esc(item.authors)}</dd>
        <dt>Journal</dt><dd><em>${esc(item.journal)}</em> ${esc(item.volume_pages || "")} (${esc(item.year)})</dd>
        <dt>DOI</dt><dd class="mono">${doiUrl(item.doi) ? `<a href="${esc(doiUrl(item.doi))}" target="_blank" rel="noopener noreferrer">${esc(item.doi)}</a>` : esc(item.doi)}</dd>
        <dt>Species</dt><dd class="italic">${esc((item.species || []).join(", "))}</dd>
        <dt>Assemblies</dt><dd class="mono">${esc((item.assembly_accessions || []).join(", ") || "—")}</dd>
      </dl></div>
      <div class="drawer-section"><h3>Summary</h3><p style="font-size:0.88rem;color:var(--color-ink-2);">${esc(item.summary)}</p></div>
      <div class="drawer-section"><h3>Updates &amp; errata</h3>${updatesHtml}</div>
    `;
    openDrawer("OomyceteGenomeIndex record", item.title, html, triggerEl);
  }

  // =========================================================================
  // REFSEQ GENES & PROTEINS (Sharded lazy loading + live FASTA viewer)
  // =========================================================================

  function getRefseqAssemblies() {
    return state.data?.refseq?.assemblies || [];
  }

  function renderRefseqStrip(containerId, activeScope, mode, onPick) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const asms = getRefseqAssemblies();
    const totals = state.data?.refseq?.totals || {};
    const totalCount = mode === "genes" ? (totals.genes ?? 0) : (totals.proteins ?? 0);
    const allActive = activeScope === "all";
    const allCard = `<button type="button" class="refseq-card${allActive ? " active" : ""}" data-rs-scope="all">
      <div class="refseq-card-top">
        <span class="refseq-card-species refseq-card-all">All ${asms.length} RefSeq assemblies</span>
        <span class="refseq-card-count">${totalCount.toLocaleString()}</span>
      </div>
      <div class="refseq-card-meta"><span>Cross-species search</span></div>
      <div class="refseq-card-sub">${mode === "genes" ? `${(totals.genes_with_go ?? 0).toLocaleString()} GO-annotated genes · ${fmtBytes(totals.genes_shards_bytes)}` : `${(totals.effector_annotated_proteins ?? 0).toLocaleString()} effector-annotated · ${fmtBytes(totals.proteins_shards_bytes)}`}</div>
    </button>`;

    const cards = asms
      .map((a) => {
        const active = activeScope === a.refseq_accession;
        const cnt = mode === "genes" ? a.gene_count : a.protein_count;
        const refTag = a.is_reference_genome ? ` · Ref` : "";
        const sub =
          mode === "genes"
            ? `${a.biotypes?.protein_coding?.toLocaleString() ?? 0} coding · ${(a.genes_with_go ?? 0).toLocaleString()} GO`
            : `${(a.named_protein_count ?? 0).toLocaleString()} named · ${(a.effector_annotated_count ?? 0).toLocaleString()} eff`;
        return `<button type="button" class="refseq-card${active ? " active" : ""}" data-rs-scope="${esc(a.refseq_accession)}">
          <div class="refseq-card-top">
            <span class="refseq-card-species">${esc(a.species)}</span>
            <span class="refseq-card-count">${cnt.toLocaleString()}</span>
          </div>
          <div class="refseq-card-meta"><span>${esc(a.refseq_accession)}</span><span>${esc(a.strain || a.assembly_level || "")}${refTag}</span></div>
          <div class="refseq-card-sub">${esc(sub)}</div>
        </button>`;
      })
      .join("");

    el.innerHTML = cards + allCard;
    el.querySelectorAll("[data-rs-scope]").forEach((btn) => {
      btn.addEventListener("click", () => onPick(btn.getAttribute("data-rs-scope")));
    });
  }

  function renderRefseqFtpBar(containerId, activeScope, mode) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (activeScope === "all") {
      const totals = state.data?.refseq?.totals || {};
      el.innerHTML = `<strong>Scope:</strong> All ${getRefseqAssemblies().length} RefSeq Oomycota nuclear assemblies (${(totals.genes ?? 0).toLocaleString()} genes, ${(totals.proteins ?? 0).toLocaleString()} proteins, ${(totals.go_term_assignments ?? 0).toLocaleString()} GO assignments). Select an individual assembly above for direct GFF3, CDS, RNA, and protein FASTA links.`;
      return;
    }
    const a = state.refseqByAcc.get(activeScope);
    if (!a) {
      el.innerHTML = "";
      return;
    }
    const files = a.ftp_files || {};
    const links = [];
    if (a.shards?.protein_faa_path) {
      links.push(`<a href="${esc(a.shards.protein_faa_path)}" download="${esc(a.refseq_accession)}_protein.faa.gz">Protein FAA (${fmtBytes(a.shards.protein_faa_bytes)})</a>`);
    }
    const labels = [
      ["genomic.gff.gz", "GFF3"],
      ["cds_from_genomic.fna.gz", "CDS FNA"],
      ["rna.fna.gz", "RNA FNA"],
      ["feature_table.txt.gz", "Feature Table"],
      ["gene_ontology.gaf.gz", "GO GAF"],
    ];
    labels.forEach(([key, lbl]) => {
      if (files[key]?.url) {
        links.push(`<a href="${esc(safeExternalUrl(files[key].url))}" target="_blank" rel="noopener noreferrer">${lbl} (${fmtBytes(files[key].bytes)})</a>`);
      }
    });
    if (a.ftp_url) {
      links.push(`<a href="${esc(safeExternalUrl(a.ftp_url))}" target="_blank" rel="noopener noreferrer">NCBI FTP</a>`);
    }
    const pairedNote = a.matched_genomes_tsv_accession
      ? ` · Paired: <button type="button" class="inline-link-btn mono" data-ftp-open-gca="${esc(a.matched_genomes_tsv_accession)}">${esc(a.matched_genomes_tsv_accession)}</button>`
      : "";
    el.innerHTML = `<strong>${esc(a.species)}</strong> (${esc(a.refseq_accession)}${a.annotation_release_date ? `, rel. ${esc(a.annotation_release_date)}` : ""}${pairedNote}) — ${links.join(" · ")}`;
    el.querySelectorAll("[data-ftp-open-gca]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gca = btn.getAttribute("data-ftp-open-gca");
        const asm = state.data.assemblies.find((x) => x.insdc_accession === gca);
        if (asm) openAssemblyDrawer(asm, state.refByAcc.get(gca) || null, btn);
      });
    });
  }

  async function ensureGenesLoaded(scope) {
    if (window.location.protocol === "file:") {
      state.genesError = "Compressed RefSeq shards cannot be fetched over file:// due to browser CORS policy. Run \"python3 -m http.server 8766 -d site\" and open http://localhost:8766/?tab=genes.";
      renderGenesView();
      return;
    }
    const asms = scope === "all" ? getRefseqAssemblies() : [state.refseqByAcc.get(scope)].filter(Boolean);
    const missing = asms.filter((a) => !state.genesCache.has(a.refseq_accession));
    if (!missing.length) {
      state.genesError = "";
      renderGenesView();
      return;
    }
    state.genesLoading = true;
    state.genesError = "";
    renderGenesStatus(`Loading ${missing.length === 1 ? `${missing[0].species} (${missing[0].refseq_accession})` : `${missing.length} RefSeq gene shards`}...`, false);
    try {
      await Promise.all(
        missing.map(async (a) => {
          const text = await fetchMaybeGzText(a.shards.genes_path);
          const payload = JSON.parse(text);
          const enriched = payload.rows.map((r) => ({
            refseq: a.refseq_accession,
            species: a.species,
            strain: a.strain,
            order: a.order,
            gene_id: r[0],
            locus_tag: r[1],
            symbol: r[2],
            biotype: r[3],
            chrom: r[4],
            genomic_acc: r[5],
            start: r[6],
            end: r[7],
            strand: r[8],
            length_bp: r[9],
            exons: r[10],
            name: r[11],
            rna_acc: r[12],
            protein_acc: r[13],
            go_count: r[14],
            go_ids: r[15],
            partial: r[16],
            isoforms: r[17],
            _hay: `${r[0]} ${r[1]} ${r[2]} ${r[3]} ${r[4]} ${r[5]} ${r[11]} ${r[12]} ${r[13]} ${r[15]} ${a.species} ${a.refseq_accession}`.toLowerCase(),
          }));
          state.genesCache.set(a.refseq_accession, enriched);
        })
      );
    } catch (err) {
      state.genesError = `Failed loading RefSeq gene data: ${err.message}`;
    } finally {
      state.genesLoading = false;
      renderGenesView();
    }
  }

  async function ensureProteinsLoaded(scope) {
    if (window.location.protocol === "file:") {
      state.proteinsError = "Compressed RefSeq shards cannot be fetched over file:// due to browser CORS policy. Run \"python3 -m http.server 8766 -d site\" and open http://localhost:8766/?tab=proteins.";
      renderProteinsView();
      return;
    }
    const asms = scope === "all" ? getRefseqAssemblies() : [state.refseqByAcc.get(scope)].filter(Boolean);
    const missing = asms.filter((a) => !state.proteinsCache.has(a.refseq_accession));
    if (!missing.length) {
      state.proteinsError = "";
      renderProteinsView();
      return;
    }
    state.proteinsLoading = true;
    state.proteinsError = "";
    renderProteinsStatus(`Loading ${missing.length === 1 ? `${missing[0].species} (${missing[0].refseq_accession})` : `${missing.length} RefSeq protein shards`}...`, false);
    try {
      await Promise.all(
        missing.map(async (a) => {
          const text = await fetchMaybeGzText(a.shards.proteins_path);
          const payload = JSON.parse(text);
          const enriched = payload.rows.map((r) => ({
            refseq: a.refseq_accession,
            species: a.species,
            strain: a.strain,
            order: a.order,
            protein_acc: r[0],
            gene_id: r[1],
            locus_tag: r[2],
            rna_acc: r[3],
            length_aa: r[4],
            mw_kda: r[5],
            sha256: r[6],
            product: r[7],
            is_hypothetical: r[8],
            go_count: r[9],
            go_ids: r[10],
            partial: r[11],
            is_effector: EFFECTOR_RE.test(r[7] || ""),
            _hay: `${r[0]} ${r[1]} ${r[2]} ${r[3]} ${r[6]} ${r[7]} ${r[10]} ${a.species} ${a.refseq_accession}`.toLowerCase(),
          }));
          state.proteinsCache.set(a.refseq_accession, enriched);
        })
      );
    } catch (err) {
      state.proteinsError = `Failed loading RefSeq protein data: ${err.message}`;
    } finally {
      state.proteinsLoading = false;
      renderProteinsView();
    }
  }

  async function ensureSeqMapLoaded(gcf) {
    if (state.seqCache.has(gcf)) return state.seqCache.get(gcf);
    const a = state.refseqByAcc.get(gcf);
    if (!a || !a.shards?.protein_faa_path) throw new Error(`No protein FASTA bundled for ${gcf}`);
    const text = await fetchMaybeGzText(a.shards.protein_faa_path);
    const map = new Map();
    let curAcc = null;
    let curHeader = "";
    let chunks = [];
    const flush = () => {
      if (curAcc) {
        map.set(curAcc, { header: curHeader, seq: chunks.join("") });
        curAcc = null;
        chunks = [];
      }
    };
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.charCodeAt(0) === 62) {
        flush();
        curHeader = line.slice(1);
        curAcc = curHeader.split(/\s+/, 1)[0];
      } else {
        chunks.push(line);
      }
    }
    flush();
    state.seqCache.set(gcf, map);
    return map;
  }

  function renderGenesStatus(msg, isError) {
    const box = document.getElementById("genes-status");
    if (!box) return;
    if (!msg) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.className = isError ? "status-banner is-error" : "status-banner";
    box.textContent = msg;
  }

  function renderProteinsStatus(msg, isError) {
    const box = document.getElementById("proteins-status");
    if (!box) return;
    if (!msg) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.className = isError ? "status-banner is-error" : "status-banner";
    box.textContent = msg;
  }

  function getLoadedGenes(scope) {
    if (scope === "all") {
      const out = [];
      for (const a of getRefseqAssemblies()) {
        const arr = state.genesCache.get(a.refseq_accession);
        if (arr) for (let i = 0; i < arr.length; i++) out.push(arr[i]);
      }
      return out;
    }
    return state.genesCache.get(scope) || [];
  }

  function getLoadedProteins(scope) {
    if (scope === "all") {
      const out = [];
      for (const a of getRefseqAssemblies()) {
        const arr = state.proteinsCache.get(a.refseq_accession);
        if (arr) for (let i = 0; i < arr.length; i++) out.push(arr[i]);
      }
      return out;
    }
    return state.proteinsCache.get(scope) || [];
  }

  function populateGenesBiotypes() {
    const sel = document.getElementById("genes-biotype-filter");
    if (!sel) return;
    const totals = state.data?.refseq?.totals?.biotypes || {};
    sel.innerHTML =
      `<option value="all">All biotypes</option>` +
      Object.entries(totals)
        .map(([k, cnt]) => `<option value="${esc(k)}">${esc(k)} (${cnt.toLocaleString()})</option>`)
        .join("");
    sel.value = state.genesBiotype;
  }

  function renderGenesView() {
    const rt = state.data?.refseq?.totals || {};
    document.getElementById("genes-subtitle").textContent =
      `${(rt.genes ?? 0).toLocaleString()} nuclear genes across ${rt.assemblies ?? 0} NCBI RefSeq Oomycota assemblies (${(rt.protein_coding_genes ?? 0).toLocaleString()} protein-coding, ${(rt.genes_with_go ?? 0).toLocaleString()} with GO annotations).`;

    renderRefseqStrip("genes-assembly-strip", state.genesScope, "genes", (scope) => {
      state.genesScope = scope;
      state.genesPage = 1;
      syncUrlParams();
      ensureGenesLoaded(scope);
    });
    renderRefseqFtpBar("genes-ftp-bar", state.genesScope, "genes");

    const loadAllBtn = document.getElementById("genes-load-all-btn");
    loadAllBtn.textContent = state.genesScope === "all" ? "Showing all 11 assemblies" : "Load all 11 assemblies";
    loadAllBtn.disabled = state.genesScope === "all" && !state.genesLoading;

    const searchInput = document.getElementById("genes-search");
    if (searchInput.value !== state.genesQuery) searchInput.value = state.genesQuery;
    document.getElementById("genes-search-clear").hidden = !state.genesQuery;
    document.getElementById("genes-search-kbd").hidden = Boolean(state.genesQuery);
    document.getElementById("genes-biotype-filter").value = state.genesBiotype;
    document.getElementById("genes-strand-filter").value = state.genesStrand;
    document.getElementById("genes-sort-select").value = state.genesSort;
    document.getElementById("genes-toggle-go").checked = state.genesGoOnly;
    document.getElementById("genes-toggle-symbol").checked = state.genesSymbolOnly;
    document.getElementById("genes-page-size").value = String(state.genesPageSize);
    document.getElementById("genes-reset-filters").hidden = !(
      state.genesQuery || state.genesBiotype !== "all" || state.genesStrand !== "all" ||
      state.genesSort !== "locus" || state.genesGoOnly || state.genesSymbolOnly
    );

    if (state.genesError) {
      renderGenesStatus(state.genesError, true);
      document.getElementById("genes-tbody").innerHTML = "";
      document.getElementById("genes-pagination").hidden = true;
      document.getElementById("genes-empty").hidden = true;
      return;
    }
    if (state.genesLoading) return;
    renderGenesStatus("", false);

    const pool = getLoadedGenes(state.genesScope);
    const tokens = norm(state.genesQuery).split(/\s+/).filter(Boolean);
    const filtered = pool.filter((g) => {
      if (state.genesBiotype !== "all" && g.biotype !== state.genesBiotype) return false;
      if (state.genesStrand !== "all" && g.strand !== state.genesStrand) return false;
      if (state.genesGoOnly && !g.go_count) return false;
      if (state.genesSymbolOnly && !g.symbol) return false;
      if (tokens.length && !tokens.every((t) => g._hay.includes(t))) return false;
      return true;
    });

    if (state.genesSort === "len_desc") filtered.sort((a, b) => b.length_bp - a.length_bp);
    else if (state.genesSort === "len_asc") filtered.sort((a, b) => a.length_bp - b.length_bp);
    else if (state.genesSort === "exons_desc") filtered.sort((a, b) => b.exons - a.exons);
    else if (state.genesSort === "go_desc") filtered.sort((a, b) => b.go_count - a.go_count);
    else if (state.genesSort === "name_asc") filtered.sort((a, b) => (a.name || a.locus_tag).localeCompare(b.name || b.locus_tag));

    state.genesFiltered = filtered;
    const scopeLabel = state.genesScope === "all" ? "all 11 RefSeq assemblies" : `${state.refseqByAcc.get(state.genesScope)?.species || state.genesScope} (${state.genesScope})`;
    document.getElementById("genes-summary").textContent =
      `Showing ${filtered.length.toLocaleString()} of ${pool.length.toLocaleString()} loaded genes in ${scopeLabel}.`;

    const tbody = document.getElementById("genes-tbody");
    const empty = document.getElementById("genes-empty");
    const pagBar = document.getElementById("genes-pagination");
    if (!filtered.length) {
      tbody.innerHTML = "";
      empty.hidden = false;
      pagBar.hidden = true;
      return;
    }
    empty.hidden = true;

    const totalPages = Math.max(1, Math.ceil(filtered.length / state.genesPageSize));
    if (state.genesPage > totalPages) state.genesPage = totalPages;
    const start = (state.genesPage - 1) * state.genesPageSize;
    const slice = filtered.slice(start, start + state.genesPageSize);

    tbody.innerHTML = slice
      .map((g, i) => {
        const idx = start + i;
        const loc = g.chrom ? `${g.chrom} (${g.genomic_acc})` : g.genomic_acc;
        const symBadge = g.symbol ? ` <span class="badge badge-symbol">${esc(g.symbol)}</span>` : "";
        const partialBadge = g.partial ? ` <span class="badge badge-placeholder">partial</span>` : "";
        const goChip = g.go_count ? ` <span class="badge badge-go">${g.go_count} GO</span>` : "";
        const protCell = g.protein_acc
          ? `<button type="button" class="inline-link-btn mono" data-gene-to-prot="${esc(g.protein_acc)}" data-gene-refseq="${esc(g.refseq)}">${esc(g.protein_acc)}</button>` +
            (g.isoforms > 1 ? ` <span class="badge badge-order">${g.isoforms} iso</span>` : "") +
            (g.rna_acc ? `<span class="cell-sub mono">${esc(g.rna_acc)}</span>` : "")
          : g.rna_acc
          ? `<span class="mono">${esc(g.rna_acc)}</span>`
          : `<span class="cell-sub">—</span>`;
        return `<tr data-gene-idx="${idx}">
          <td><button type="button" class="inline-link-btn mono" style="font-weight:600;">${esc(g.locus_tag || g.gene_id)}</button>${symBadge}<span class="cell-sub mono">GeneID:${esc(g.gene_id)}</span></td>
          <td><span class="italic">${esc(g.species)}</span><span class="cell-sub mono">${esc(g.refseq)}</span></td>
          <td><span class="badge badge-order">${esc(g.biotype)}</span>${partialBadge}</td>
          <td><span class="mono">${esc(loc)}</span><span class="cell-sub mono">${g.start.toLocaleString()}–${g.end.toLocaleString()} (${esc(g.strand)})</span></td>
          <td class="num"><span class="mono">${fmtBp(g.length_bp)}</span><span class="cell-sub mono">${g.exons ? `${g.exons} exon${g.exons === 1 ? "" : "s"}` : "—"}</span></td>
          <td>${esc(g.name || "—")}${goChip}</td>
          <td>${protCell}</td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-gene-idx]").forEach((tr) => {
      tr.addEventListener("click", (evt) => {
        if (evt.target.closest("[data-gene-to-prot]")) {
          const b = evt.target.closest("[data-gene-to-prot]");
          openProteinsFor(b.getAttribute("data-gene-refseq"), b.getAttribute("data-gene-to-prot"), true);
          return;
        }
        if (evt.target.closest("a")) return;
        const g = filtered[Number(tr.getAttribute("data-gene-idx"))];
        openGeneDrawer(g, evt.target);
      });
    });

    pagBar.hidden = filtered.length <= state.genesPageSize;
    document.getElementById("genes-pagination-info").textContent =
      `Rows ${(start + 1).toLocaleString()}–${Math.min(start + state.genesPageSize, filtered.length).toLocaleString()} of ${filtered.length.toLocaleString()} (page ${state.genesPage} of ${totalPages})`;
    document.getElementById("genes-page-prev").disabled = state.genesPage <= 1;
    document.getElementById("genes-page-next").disabled = state.genesPage >= totalPages;
  }

  function renderProteinsView() {
    const rt = state.data?.refseq?.totals || {};
    document.getElementById("proteins-subtitle").textContent =
      `${(rt.proteins ?? 0).toLocaleString()} predicted RefSeq proteins across ${rt.assemblies ?? 0} Oomycota assemblies (${(rt.named_proteins ?? 0).toLocaleString()} named, ${(rt.effector_annotated_proteins ?? 0).toLocaleString()} effector-annotated) — live FASTA viewer & SHA-256 checksums.`;

    renderRefseqStrip("proteins-assembly-strip", state.proteinsScope, "proteins", (scope) => {
      state.proteinsScope = scope;
      state.proteinsPage = 1;
      syncUrlParams();
      ensureProteinsLoaded(scope);
    });
    renderRefseqFtpBar("proteins-ftp-bar", state.proteinsScope, "proteins");

    const loadAllBtn = document.getElementById("proteins-load-all-btn");
    loadAllBtn.textContent = state.proteinsScope === "all" ? "Showing all 11 assemblies" : "Load all 11 assemblies";
    loadAllBtn.disabled = state.proteinsScope === "all" && !state.proteinsLoading;

    const searchInput = document.getElementById("proteins-search");
    if (searchInput.value !== state.proteinsQuery) searchInput.value = state.proteinsQuery;
    document.getElementById("proteins-search-clear").hidden = !state.proteinsQuery;
    document.getElementById("proteins-search-kbd").hidden = Boolean(state.proteinsQuery);
    document.getElementById("proteins-class-filter").value = state.proteinsClass;
    document.getElementById("proteins-len-filter").value = state.proteinsLen;
    document.getElementById("proteins-sort-select").value = state.proteinsSort;
    document.getElementById("proteins-toggle-go").checked = state.proteinsGoOnly;
    document.getElementById("proteins-page-size").value = String(state.proteinsPageSize);
    document.getElementById("proteins-reset-filters").hidden = !(
      state.proteinsQuery || state.checksumFilter || state.proteinsClass !== "all" ||
      state.proteinsLen !== "all" || state.proteinsSort !== "acc" || state.proteinsGoOnly
    );

    const paramBanner = document.getElementById("proteins-param-banner");
    paramBanner.hidden = !state.checksumFilter;
    if (state.checksumFilter) paramBanner.textContent = `Active federated SHA-256 checksum filter: ${state.checksumFilter}`;

    if (state.proteinsError) {
      renderProteinsStatus(state.proteinsError, true);
      document.getElementById("proteins-tbody").innerHTML = "";
      document.getElementById("proteins-pagination").hidden = true;
      document.getElementById("proteins-empty").hidden = true;
      return;
    }
    if (state.proteinsLoading) return;
    renderProteinsStatus("", false);

    const pool = getLoadedProteins(state.proteinsScope);
    const tokens = norm(state.proteinsQuery).split(/\s+/).filter(Boolean);
    const cksumTarget = norm(state.checksumFilter);
    const filtered = pool.filter((p) => {
      if (cksumTarget && !p.sha256.includes(cksumTarget)) return false;
      if (state.proteinsClass === "named" && p.is_hypothetical) return false;
      if (state.proteinsClass === "hypothetical" && !p.is_hypothetical) return false;
      if (state.proteinsClass === "effector" && !p.is_effector) return false;
      if (state.proteinsLen === "short" && p.length_aa >= 150) return false;
      if (state.proteinsLen === "medium" && (p.length_aa < 150 || p.length_aa > 400)) return false;
      if (state.proteinsLen === "long" && (p.length_aa <= 400 || p.length_aa > 1000)) return false;
      if (state.proteinsLen === "xlarge" && p.length_aa <= 1000) return false;
      if (state.proteinsGoOnly && !p.go_count) return false;
      if (tokens.length && !tokens.every((t) => p._hay.includes(t))) return false;
      return true;
    });

    if (state.proteinsSort === "len_desc") filtered.sort((a, b) => b.length_aa - a.length_aa);
    else if (state.proteinsSort === "len_asc") filtered.sort((a, b) => a.length_aa - b.length_aa);
    else if (state.proteinsSort === "go_desc") filtered.sort((a, b) => b.go_count - a.go_count);
    else if (state.proteinsSort === "product_asc") filtered.sort((a, b) => (a.product || "").localeCompare(b.product || ""));

    state.proteinsFiltered = filtered;
    const scopeLabel = state.proteinsScope === "all" ? "all 11 RefSeq assemblies" : `${state.refseqByAcc.get(state.proteinsScope)?.species || state.proteinsScope} (${state.proteinsScope})`;
    document.getElementById("proteins-summary").textContent =
      `Showing ${filtered.length.toLocaleString()} of ${pool.length.toLocaleString()} loaded proteins in ${scopeLabel}. Click any row to view its FASTA sequence.`;

    const faaBtn = document.getElementById("proteins-export-faa-btn");
    faaBtn.disabled = filtered.length === 0;
    faaBtn.title = filtered.length > 5000 ? "Exports up to the first 5,000 matching sequences (or download the full .faa.gz from the bar above)." : "Download FASTA of matching proteins";

    const tbody = document.getElementById("proteins-tbody");
    const empty = document.getElementById("proteins-empty");
    const pagBar = document.getElementById("proteins-pagination");
    if (!filtered.length) {
      tbody.innerHTML = "";
      empty.hidden = false;
      pagBar.hidden = true;
      return;
    }
    empty.hidden = true;

    const totalPages = Math.max(1, Math.ceil(filtered.length / state.proteinsPageSize));
    if (state.proteinsPage > totalPages) state.proteinsPage = totalPages;
    const start = (state.proteinsPage - 1) * state.proteinsPageSize;
    const slice = filtered.slice(start, start + state.proteinsPageSize);

    tbody.innerHTML = slice
      .map((p, i) => {
        const idx = start + i;
        const effBadge = p.is_effector ? ` <span class="badge badge-effector">effector</span>` : "";
        const goChip = p.go_count ? ` <span class="badge badge-go">${p.go_count} GO</span>` : "";
        const locusBtn = p.locus_tag
          ? `<button type="button" class="inline-link-btn mono" data-prot-to-gene="${esc(p.locus_tag)}" data-prot-refseq="${esc(p.refseq)}">${esc(p.locus_tag)}</button>`
          : `<span class="mono">${esc(p.gene_id || "—")}</span>`;
        return `<tr data-prot-idx="${idx}">
          <td><button type="button" class="inline-link-btn mono" style="font-weight:600;">${esc(p.protein_acc)}</button>${p.rna_acc ? `<span class="cell-sub mono">${esc(p.rna_acc)}</span>` : ""}</td>
          <td><span class="italic">${esc(p.species)}</span><span class="cell-sub mono">${esc(p.refseq)}</span></td>
          <td>${locusBtn}<span class="cell-sub mono">GeneID:${esc(p.gene_id || "—")}</span></td>
          <td class="num"><span class="mono">${p.length_aa.toLocaleString()} aa</span><span class="cell-sub mono">${p.mw_kda.toFixed(1)} kDa</span></td>
          <td>${esc(p.product || "—")}${effBadge}${goChip}</td>
          <td><button type="button" class="sha-chip" data-copy-sha="${esc(p.sha256)}" title="${esc(p.sha256)} — click to copy full SHA-256">${esc(p.sha256.slice(0, 12))}…</button></td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr[data-prot-idx]").forEach((tr) => {
      tr.addEventListener("click", (evt) => {
        const copyBtn = evt.target.closest("[data-copy-sha]");
        if (copyBtn) {
          evt.stopPropagation();
          copyText(copyBtn.getAttribute("data-copy-sha"), copyBtn, "Copied!");
          return;
        }
        const geneBtn = evt.target.closest("[data-prot-to-gene]");
        if (geneBtn) {
          evt.stopPropagation();
          openGenesFor(geneBtn.getAttribute("data-prot-refseq"), geneBtn.getAttribute("data-prot-to-gene"));
          return;
        }
        if (evt.target.closest("a")) return;
        const p = filtered[Number(tr.getAttribute("data-prot-idx"))];
        openProteinDrawer(p, evt.target);
      });
    });

    pagBar.hidden = filtered.length <= state.proteinsPageSize;
    document.getElementById("proteins-pagination-info").textContent =
      `Rows ${(start + 1).toLocaleString()}–${Math.min(start + state.proteinsPageSize, filtered.length).toLocaleString()} of ${filtered.length.toLocaleString()} (page ${state.proteinsPage} of ${totalPages})`;
    document.getElementById("proteins-page-prev").disabled = state.proteinsPage <= 1;
    document.getElementById("proteins-page-next").disabled = state.proteinsPage >= totalPages;
  }

  function openGeneDrawer(g, triggerEl) {
    const a = state.refseqByAcc.get(g.refseq);
    const goList = g.go_ids ? g.go_ids.split("|").filter(Boolean) : [];
    const goHtml = goList.length
      ? `<div class="go-chip-list">${goList.map((id) => `<a class="go-chip" href="${esc(quickGoUrl(id))}" target="_blank" rel="noopener noreferrer">${esc(id)}</a>`).join("")}</div>`
      : `<p style="font-size:0.84rem;color:var(--color-muted);">No RefSeq GO terms assigned in GAF.</p>`;
    const pairedGca = a?.matched_genomes_tsv_accession || "";
    const html = `
      <div class="drawer-section"><div class="badge-stack">
        <span class="badge badge-order">${esc(g.biotype)}</span>
        ${g.symbol ? `<span class="badge badge-symbol">${esc(g.symbol)}</span>` : ""}
        ${g.partial ? `<span class="badge badge-placeholder">partial</span>` : ""}
        ${g.order ? `<span class="badge badge-order">${esc(g.order)}</span>` : ""}
        ${g.isoforms > 1 ? `<span class="badge badge-tier-b">${g.isoforms} isoforms</span>` : ""}
      </div></div>
      <div class="drawer-section"><h3>Product &amp; genomic coordinates</h3>
        <p style="font-size:0.9rem;color:var(--color-ink);margin-bottom:10px;">${esc(g.name || "Unnamed locus")}</p>
        <dl class="kv-list">
          <dt>Species</dt><dd><span class="italic">${esc(g.species)}</span>${g.strain ? ` (${esc(g.strain)})` : ""}</dd>
          <dt>Sequence</dt><dd class="mono">${g.chrom ? `${esc(g.chrom)} · ` : ""}${esc(g.genomic_acc)}</dd>
          <dt>Coordinates</dt><dd class="mono">${g.start.toLocaleString()}–${g.end.toLocaleString()} (strand ${esc(g.strand)})</dd>
          <dt>Length / Exons</dt><dd class="mono">${g.length_bp.toLocaleString()} bp · ${g.exons ? `${g.exons} exon${g.exons === 1 ? "" : "s"}` : "—"}</dd>
        </dl>
      </div>
      <div class="drawer-section"><h3>Identifiers &amp; linked sequences</h3>
        <dl class="kv-list">
          <dt>NCBI GeneID</dt><dd class="mono"><a href="${esc(ncbiGeneUrl(g.gene_id))}" target="_blank" rel="noopener noreferrer">${esc(g.gene_id)}</a></dd>
          <dt>Locus tag</dt><dd class="mono">${esc(g.locus_tag || "—")}</dd>
          <dt>Primary RNA</dt><dd class="mono">${g.rna_acc ? `<a href="https://www.ncbi.nlm.nih.gov/nuccore/${esc(g.rna_acc)}" target="_blank" rel="noopener noreferrer">${esc(g.rna_acc)}</a>` : "—"}</dd>
          <dt>Primary protein</dt><dd class="mono">${g.protein_acc ? `<a href="${esc(ncbiProteinUrl(g.protein_acc))}" target="_blank" rel="noopener noreferrer">${esc(g.protein_acc)}</a>` : "—"}</dd>
          <dt>RefSeq assembly</dt><dd class="mono"><a href="${esc(ncbiRefseqAssemblyUrl(g.refseq))}" target="_blank" rel="noopener noreferrer">${esc(g.refseq)}</a></dd>
          ${pairedGca ? `<dt>Paired GenBank</dt><dd class="mono"><button type="button" class="inline-link-btn mono" data-gdrawer-gca="${esc(pairedGca)}">${esc(pairedGca)}</button></dd>` : ""}
        </dl>
        <div class="drawer-actions-row">
          ${g.protein_acc ? `<button type="button" class="btn btn--primary btn--sm" data-gdrawer-prot="${esc(g.protein_acc)}">View protein FASTA</button>` : ""}
          ${g.isoforms > 1 && g.locus_tag ? `<button type="button" class="btn btn--secondary btn--sm" data-gdrawer-iso="${esc(g.locus_tag)}">All ${g.isoforms} isoforms</button>` : ""}
          <a class="btn btn--secondary btn--sm" href="${esc(openEffectorsUrl(g.species))}" target="_blank" rel="noopener noreferrer">OpenEffectors</a>
        </div>
      </div>
      <div class="drawer-section"><h3>Gene Ontology (${goList.length})</h3>${goHtml}</div>
    `;
    openDrawer("RefSeq gene record", `${g.locus_tag || g.gene_id}${g.symbol ? ` (${g.symbol})` : ""}`, html, triggerEl);
    const body = document.getElementById("drawer-body");
    const pBtn = body.querySelector("[data-gdrawer-prot]");
    if (pBtn) pBtn.addEventListener("click", () => {
      closeDrawer();
      openProteinsFor(g.refseq, pBtn.getAttribute("data-gdrawer-prot"), true);
    });
    const iBtn = body.querySelector("[data-gdrawer-iso]");
    if (iBtn) iBtn.addEventListener("click", () => {
      closeDrawer();
      openProteinsFor(g.refseq, iBtn.getAttribute("data-gdrawer-iso"), false);
    });
    const gcaBtn = body.querySelector("[data-gdrawer-gca]");
    if (gcaBtn) gcaBtn.addEventListener("click", () => {
      const asm = state.data.assemblies.find((x) => x.insdc_accession === pairedGca);
      if (asm) openAssemblyDrawer(asm, state.refByAcc.get(pairedGca) || null, gcaBtn);
    });
  }

  function openProteinDrawer(p, triggerEl) {
    const a = state.refseqByAcc.get(p.refseq);
    const goList = p.go_ids ? p.go_ids.split("|").filter(Boolean) : [];
    const goHtml = goList.length
      ? `<div class="go-chip-list">${goList.map((id) => `<a class="go-chip" href="${esc(quickGoUrl(id))}" target="_blank" rel="noopener noreferrer">${esc(id)}</a>`).join("")}</div>`
      : `<p style="font-size:0.84rem;color:var(--color-muted);">No RefSeq GO terms assigned in GAF.</p>`;
    const html = `
      <div class="drawer-section"><div class="badge-stack">
        <span class="badge badge-go">RefSeq</span>
        ${p.order ? `<span class="badge badge-order">${esc(p.order)}</span>` : ""}
        ${p.is_effector ? `<span class="badge badge-effector">effector-annotated</span>` : ""}
        ${p.is_hypothetical ? `<span class="badge badge-placeholder">hypothetical / uncharacterized</span>` : ""}
        ${p.partial ? `<span class="badge badge-placeholder">partial</span>` : ""}
      </div></div>
      <div class="drawer-section"><h3>Amino acid sequence (FASTA)</h3>
        <div class="fasta-actions">
          <button type="button" class="btn btn--primary btn--sm" id="pdrawer-copy-fasta" disabled>Copy FASTA</button>
          <button type="button" class="btn btn--secondary btn--sm" id="pdrawer-copy-seq" disabled>Copy sequence</button>
          <button type="button" class="btn btn--secondary btn--sm" id="pdrawer-dl-fasta" disabled>Download .faa</button>
        </div>
        <pre class="fasta-box" id="pdrawer-fasta-box">Loading sequence from ${esc(p.refseq)} protein FASTA...</pre>
      </div>
      <div class="drawer-section"><h3>Properties &amp; checksum</h3>
        <dl class="kv-list">
          <dt>Product</dt><dd>${esc(p.product || "—")}</dd>
          <dt>Species</dt><dd><span class="italic">${esc(p.species)}</span>${p.strain ? ` (${esc(p.strain)})` : ""}</dd>
          <dt>Length / MW</dt><dd class="mono">${p.length_aa.toLocaleString()} aa · ${p.mw_kda.toFixed(2)} kDa</dd>
          <dt>SHA-256</dt><dd class="mono" style="font-size:0.75rem;word-break:break-all;">${esc(p.sha256)} <button type="button" class="sha-chip" id="pdrawer-copy-sha">Copy</button></dd>
        </dl>
        <p style="font-size:0.76rem;color:var(--color-muted);margin-top:6px;">${esc(state.data?.refseq?.checksum_spec || "SHA-256 of uppercase amino acid sequence without whitespace or trailing '*'.")}</p>
      </div>
      <div class="drawer-section"><h3>Identifiers &amp; links</h3>
        <dl class="kv-list">
          <dt>NCBI Protein</dt><dd class="mono"><a href="${esc(ncbiProteinUrl(p.protein_acc))}" target="_blank" rel="noopener noreferrer">${esc(p.protein_acc)}</a> · <a href="${esc(ncbiIpgUrl(p.protein_acc))}" target="_blank" rel="noopener noreferrer">IPG</a></dd>
          <dt>Transcript</dt><dd class="mono">${p.rna_acc ? `<a href="https://www.ncbi.nlm.nih.gov/nuccore/${esc(p.rna_acc)}" target="_blank" rel="noopener noreferrer">${esc(p.rna_acc)}</a>` : "—"}</dd>
          <dt>Locus / GeneID</dt><dd class="mono">${p.locus_tag ? `<button type="button" class="inline-link-btn mono" id="pdrawer-to-gene">${esc(p.locus_tag)}</button>` : "—"} · <a href="${esc(ncbiGeneUrl(p.gene_id))}" target="_blank" rel="noopener noreferrer">GeneID:${esc(p.gene_id || "—")}</a></dd>
          <dt>RefSeq assembly</dt><dd class="mono"><a href="${esc(ncbiRefseqAssemblyUrl(p.refseq))}" target="_blank" rel="noopener noreferrer">${esc(p.refseq)}</a>${a?.ftp_files?.["cds_from_genomic.fna.gz"] ? ` · <a href="${esc(safeExternalUrl(a.ftp_files["cds_from_genomic.fna.gz"].url))}" target="_blank" rel="noopener noreferrer">CDS FASTA</a>` : ""}</dd>
        </dl>
        <div class="drawer-actions-row">
          <a class="btn btn--secondary btn--sm" href="${esc(openEffectorsUrl(p.species))}" target="_blank" rel="noopener noreferrer">OpenEffectors</a>
        </div>
      </div>
      <div class="drawer-section"><h3>Gene Ontology (${goList.length})</h3>${goHtml}</div>
    `;
    openDrawer("RefSeq protein record", p.protein_acc, html, triggerEl);

    const copyShaBtn = document.getElementById("pdrawer-copy-sha");
    if (copyShaBtn) copyShaBtn.addEventListener("click", () => copyText(p.sha256, copyShaBtn, "Copied!"));
    const toGeneBtn = document.getElementById("pdrawer-to-gene");
    if (toGeneBtn) toGeneBtn.addEventListener("click", () => {
      closeDrawer();
      openGenesFor(p.refseq, p.locus_tag);
    });

    const box = document.getElementById("pdrawer-fasta-box");
    const copyFastaBtn = document.getElementById("pdrawer-copy-fasta");
    const copySeqBtn = document.getElementById("pdrawer-copy-seq");
    const dlBtn = document.getElementById("pdrawer-dl-fasta");

    ensureSeqMapLoaded(p.refseq)
      .then((map) => {
        if (document.getElementById("pdrawer-fasta-box") !== box) return;
        const entry = map.get(p.protein_acc);
        if (!entry) {
          box.textContent = `Sequence for ${p.protein_acc} was not found inside ${p.refseq}.faa.gz.`;
          return;
        }
        const fastaStr = `>${entry.header}\n${wrapFasta(entry.seq, 60)}\n`;
        box.textContent = fastaStr;
        copyFastaBtn.disabled = false;
        copySeqBtn.disabled = false;
        dlBtn.disabled = false;
        copyFastaBtn.addEventListener("click", () => copyText(fastaStr, copyFastaBtn, "Copied FASTA"));
        copySeqBtn.addEventListener("click", () => copyText(entry.seq, copySeqBtn, "Copied seq"));
        dlBtn.addEventListener("click", () => {
          const blob = new Blob([fastaStr], { type: "text/plain;charset=utf-8" });
          const link = document.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = `${p.protein_acc}.faa`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      })
      .catch((err) => {
        if (document.getElementById("pdrawer-fasta-box") === box) {
          box.textContent = `Could not load sequence (${err.message}).`;
        }
      });
  }

  function openGenesFor(refseqAcc, query) {
    state.view = "genes";
    state.genesScope = refseqAcc;
    state.genesQuery = query || "";
    state.genesBiotype = "all";
    state.genesStrand = "all";
    state.genesGoOnly = false;
    state.genesSymbolOnly = false;
    state.genesPage = 1;
    renderViews();
    syncUrlParams();
    ensureGenesLoaded(refseqAcc);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function openProteinsFor(refseqAcc, query, autoOpenExact = false) {
    state.view = "proteins";
    state.proteinsScope = refseqAcc;
    state.proteinsQuery = query || "";
    state.checksumFilter = "";
    state.proteinsClass = "all";
    state.proteinsLen = "all";
    state.proteinsGoOnly = false;
    state.proteinsPage = 1;
    renderViews();
    syncUrlParams();
    ensureProteinsLoaded(refseqAcc).then(() => {
      if (autoOpenExact && query) {
        const hit = getLoadedProteins(refseqAcc).find((p) => p.protein_acc === query);
        if (hit) openProteinDrawer(hit, null);
      }
    });
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function exportFilteredGenesTsv() {
    const cols = ["refseq", "species", "strain", "order", "gene_id", "locus_tag", "symbol", "biotype", "chrom", "genomic_acc", "start", "end", "strand", "length_bp", "exons", "name", "rna_acc", "protein_acc", "isoforms", "go_count", "go_ids", "partial"];
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    const lines = [cols.join("\t")].concat(state.genesFiltered.map((r) => cols.map((k) => clean(r[k])).join("\t")));
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/tab-separated-values;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `openoomycetes_refseq_genes_${state.genesScope}_${state.genesFiltered.length}.tsv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportFilteredProteinsTsv() {
    const cols = ["refseq", "species", "strain", "order", "protein_acc", "rna_acc", "gene_id", "locus_tag", "length_aa", "mw_kda", "sha256", "product", "is_hypothetical", "is_effector", "go_count", "go_ids", "partial"];
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    const lines = [cols.join("\t")].concat(state.proteinsFiltered.map((r) => cols.map((k) => clean(r[k])).join("\t")));
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/tab-separated-values;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `openoomycetes_refseq_proteins_${state.proteinsScope}_${state.proteinsFiltered.length}.tsv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function exportFilteredProteinsFasta() {
    const subset = state.proteinsFiltered.slice(0, 5000);
    if (!subset.length) return;
    const btn = document.getElementById("proteins-export-faa-btn");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Building FASTA...";
    try {
      const gcfs = [...new Set(subset.map((p) => p.refseq))];
      await Promise.all(gcfs.map((gcf) => ensureSeqMapLoaded(gcf)));
      const chunks = [];
      for (const p of subset) {
        const entry = state.seqCache.get(p.refseq)?.get(p.protein_acc);
        if (entry) chunks.push(`>${entry.header}\n${wrapFasta(entry.seq, 60)}\n`);
      }
      const blob = new Blob(chunks, { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `openoomycetes_refseq_proteins_${state.proteinsScope}_${chunks.length}.faa`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      renderProteinsStatus(`Could not build FASTA export: ${err.message}`, true);
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }

  function exportFilteredTsv() {
    const cols = [
      "species", "genus", "order", "family", "strain_isolate", "insdc_accession",
      "ncbi_taxid_species", "assembly_source_label", "annotation_source_label",
      "assembly_level", "bioproject", "triage_tier",
      "total_bp", "scaffolds", "n50", "l50", "n90", "gc_pct", "n_pct", "gap_count",
      "odb10_C", "odb10_S", "odb10_D", "odb10_F", "odb10_M",
      "odb12_C", "odb12_S", "odb12_D", "odb12_F", "odb12_M",
      "assembly_url", "annotation_url",
    ];
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    const lines = [cols.join("\t")].concat(
      state.lastFilteredAll.map((row) => {
        const q1 = row.qc_stage1 || {};
        const q2 = row.qc_stage2 || {};
        const map = {
          ...row, total_bp: q1.total_bp, scaffolds: q1.scaffolds, n50: q1.n50, l50: q1.l50, n90: q1.n90,
          gc_pct: q1.gc_pct, n_pct: q1.n_pct, gap_count: q1.gap_count,
          odb10_C: q1.C, odb10_S: q1.S, odb10_D: q1.D, odb10_F: q1.F, odb10_M: q1.M,
          odb12_C: q2.C, odb12_S: q2.S, odb12_D: q2.D, odb12_F: q2.F, odb12_M: q2.M,
        };
        return cols.map((k) => clean(map[k])).join("\t");
      })
    );
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/tab-separated-values;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `openoomycetes_assemblies_qc_${state.lastFilteredAll.length}.tsv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function renderViews() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      const id = btn.getAttribute("data-view");
      const active = id === state.view;
      btn.setAttribute("aria-selected", String(active));
      btn.setAttribute("tabindex", active ? "0" : "-1");
      document.getElementById(`view-${id}`).hidden = !active;
    });

    const isAll = state.genomeSub === "all";
    document.getElementById("sub-ref").setAttribute("aria-pressed", String(!isAll));
    document.getElementById("sub-all").setAttribute("aria-pressed", String(isAll));
    document.getElementById("panel-ref").hidden = isAll;
    document.getElementById("panel-all").hidden = !isAll;

    document.getElementById("status-filter-wrap").hidden = isAll;
    document.getElementById("genus-filter-wrap").hidden = !isAll;
    document.getElementById("tier-filter-wrap").hidden = !isAll;
    document.getElementById("source-filter-wrap").hidden = !isAll;
    document.getElementById("level-filter-wrap").hidden = !isAll;
    document.getElementById("sort-select-wrap").hidden = !isAll;
    document.getElementById("annotated-wrap").hidden = !isAll;
    document.getElementById("unannotated-wrap").hidden = !isAll;
    document.getElementById("external-wrap").hidden = !isAll;
  }

  function renderAll() {
    const searchInput = document.getElementById("global-search");
    if (searchInput.value !== state.query) searchInput.value = state.query;
    const hasSearch = Boolean(state.query);
    document.getElementById("search-clear").hidden = !hasSearch;
    document.getElementById("search-kbd").hidden = hasSearch;

    const hasAnyFilter =
      hasSearch || Boolean(state.taxidFilter) || Boolean(state.checksumFilter) ||
      state.orderFilter !== "all" || state.statusFilter !== "all" || state.genusFilter !== "all" ||
      state.tierFilter !== "all" || state.sourceFilter !== "all" || state.levelFilter !== "all" ||
      state.sortBy !== "default" || state.annotatedOnly || state.unannotatedOnly || state.externalOnly;
    document.getElementById("reset-filters").hidden = !hasAnyFilter;

    const paramBanner = document.getElementById("active-param-banner");
    const extraParts = [];
    if (state.taxidFilter) extraParts.push(`NCBI TaxID filter: ${state.taxidFilter}`);
    if (state.checksumFilter) extraParts.push(`Protein SHA-256 filter: ${state.checksumFilter}`);
    paramBanner.hidden = !extraParts.length;
    if (extraParts.length) paramBanner.textContent = `Active URL query constraint — ${extraParts.join(" · ")}`;

    document.getElementById("status-filter").value = state.statusFilter;
    document.getElementById("genus-filter").value = state.genusFilter;
    document.getElementById("tier-filter").value = state.tierFilter;
    document.getElementById("source-filter").value = state.sourceFilter;
    document.getElementById("level-filter").value = state.levelFilter;
    document.getElementById("sort-select").value = state.sortBy;
    document.getElementById("toggle-annotated").checked = state.annotatedOnly;
    document.getElementById("toggle-unannotated").checked = state.unannotatedOnly;
    document.getElementById("toggle-external").checked = state.externalOnly;

    renderOrderFilters();
    renderTriageStrip();

    const refRows = filterRefRows();
    const allRows = filterAllAssemblies();
    document.getElementById("count-sub-ref").textContent = refRows.length;
    document.getElementById("count-sub-all").textContent = allRows.length;

    renderRefTable(refRows);
    renderAllAssembliesTable(allRows);
    renderLiterature(state.data.literature);
    renderTree();
    renderOverview();
    renderViews();
    syncUrlParams();
  }

  function handleJump(target) {
    resetGenomeFilters();
    if (target === "external") {
      state.view = "genomes"; state.genomeSub = "all"; state.externalOnly = true;
    } else if (target === "tier-c") {
      state.view = "genomes"; state.genomeSub = "all"; state.tierFilter = "C_high_dup"; state.sortBy = "d_desc";
    } else if (target === "pythiales") {
      state.view = "genomes"; state.genomeSub = "all"; state.orderFilter = "Pythiales"; state.unannotatedOnly = true;
    } else if (target === "ref") {
      state.view = "genomes"; state.genomeSub = "ref";
    } else {
      state.view = "genomes"; state.genomeSub = "all";
    }
    renderAll();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function wireEvents() {
    document.getElementById("brand-home").addEventListener("click", () => {
      state.view = "overview";
      renderViews();
      syncUrlParams();
      window.scrollTo({ top: 0, behavior: "instant" });
    });

    document.getElementById("hero-open-all").addEventListener("click", () => handleJump("all"));
    document.getElementById("hero-open-ref").addEventListener("click", () => handleJump("ref"));
    document.getElementById("jump-all-assemblies").addEventListener("click", () => {
      state.genomeSub = "all";
      renderViews();
      syncUrlParams();
    });

    document.querySelectorAll("[data-jump]").forEach((el) => {
      el.addEventListener("click", () => handleJump(el.getAttribute("data-jump")));
    });
    document.querySelectorAll("[data-open-view]").forEach((el) => {
      el.addEventListener("click", () => {
        const v = el.getAttribute("data-open-view");
        state.view = v;
        renderViews();
        syncUrlParams();
        if (v === "genes") ensureGenesLoaded(state.genesScope);
        if (v === "proteins") ensureProteinsLoaded(state.proteinsScope);
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.getAttribute("data-view");
        state.view = v;
        renderViews();
        syncUrlParams();
        if (v === "genes") ensureGenesLoaded(state.genesScope);
        if (v === "proteins") ensureProteinsLoaded(state.proteinsScope);
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      btn.addEventListener("keydown", (evt) => {
        const tabs = Array.from(document.querySelectorAll(".nav-tab"));
        const idx = tabs.indexOf(btn);
        let nextIdx = -1;
        if (evt.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        if (evt.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        if (nextIdx >= 0) {
          evt.preventDefault();
          tabs[nextIdx].focus();
          const v = tabs[nextIdx].getAttribute("data-view");
          state.view = v;
          renderViews();
          syncUrlParams();
          if (v === "genes") ensureGenesLoaded(state.genesScope);
          if (v === "proteins") ensureProteinsLoaded(state.proteinsScope);
        }
      });
    });

    document.getElementById("sub-ref").addEventListener("click", () => { state.genomeSub = "ref"; renderViews(); syncUrlParams(); });
    document.getElementById("sub-all").addEventListener("click", () => { state.genomeSub = "all"; renderViews(); syncUrlParams(); });

    const searchInput = document.getElementById("global-search");
    searchInput.addEventListener("input", () => { state.query = searchInput.value; state.page = 1; renderAll(); });
    document.getElementById("search-clear").addEventListener("click", () => { state.query = ""; state.page = 1; searchInput.focus(); renderAll(); });
    document.getElementById("reset-filters").addEventListener("click", () => { resetGenomeFilters(); renderAll(); });

    document.querySelectorAll(".example-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.query = chip.getAttribute("data-query") || "";
        state.page = 1;
        if (chip.getAttribute("data-sub") === "all") state.genomeSub = "all";
        renderAll();
      });
    });

    document.getElementById("order-filters").addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-order]");
      if (!btn) return;
      state.orderFilter = btn.getAttribute("data-order");
      state.page = 1;
      renderAll();
    });

    document.getElementById("triage-strip").addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-tier-pill]");
      if (!btn) return;
      state.tierFilter = btn.getAttribute("data-tier-pill");
      state.page = 1;
      renderAll();
    });

    document.getElementById("status-filter").addEventListener("change", (e) => { state.statusFilter = e.target.value; renderAll(); });
    document.getElementById("genus-filter").addEventListener("change", (e) => { state.genusFilter = e.target.value; state.page = 1; renderAll(); });
    document.getElementById("tier-filter").addEventListener("change", (e) => { state.tierFilter = e.target.value; state.page = 1; renderAll(); });
    document.getElementById("source-filter").addEventListener("change", (e) => { state.sourceFilter = e.target.value; state.page = 1; renderAll(); });
    document.getElementById("level-filter").addEventListener("change", (e) => { state.levelFilter = e.target.value; state.page = 1; renderAll(); });
    document.getElementById("sort-select").addEventListener("change", (e) => { state.sortBy = e.target.value; state.page = 1; renderAll(); });
    document.getElementById("toggle-annotated").addEventListener("change", (e) => {
      state.annotatedOnly = e.target.checked;
      if (state.annotatedOnly) state.unannotatedOnly = false;
      state.page = 1;
      renderAll();
    });
    document.getElementById("toggle-unannotated").addEventListener("change", (e) => {
      state.unannotatedOnly = e.target.checked;
      if (state.unannotatedOnly) state.annotatedOnly = false;
      state.page = 1;
      renderAll();
    });
    document.getElementById("toggle-external").addEventListener("change", (e) => { state.externalOnly = e.target.checked; state.page = 1; renderAll(); });

    document.getElementById("page-size-select").addEventListener("change", (e) => {
      state.pageSize = Number(e.target.value) || 50;
      state.page = 1;
      renderAllAssembliesTable(state.lastFilteredAll);
    });
    document.getElementById("page-prev").addEventListener("click", () => {
      if (state.page > 1) {
        state.page -= 1;
        renderAllAssembliesTable(state.lastFilteredAll);
        document.getElementById("panel-all").scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    document.getElementById("page-next").addEventListener("click", () => {
      const totalPages = Math.max(1, Math.ceil(state.lastFilteredAll.length / state.pageSize));
      if (state.page < totalPages) {
        state.page += 1;
        renderAllAssembliesTable(state.lastFilteredAll);
        document.getElementById("panel-all").scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    document.getElementById("export-tsv-btn").addEventListener("click", exportFilteredTsv);

    document.getElementById("tree-expand-all").addEventListener("click", () => {
      state.expandedNodes = new Set(collectAllNodeIds(state.data.clades.root));
      renderTree();
    });
    document.getElementById("tree-collapse-orders").addEventListener("click", () => {
      state.expandedNodes = new Set(BACKBONE_EXPAND);
      renderTree();
    });

    document.getElementById("drawer-close").addEventListener("click", closeDrawer);
    document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);

    // Genes tab controls
    let genesDebounce = null;
    const genesSearch = document.getElementById("genes-search");
    genesSearch.addEventListener("input", () => {
      state.genesQuery = genesSearch.value;
      state.genesPage = 1;
      clearTimeout(genesDebounce);
      genesDebounce = setTimeout(() => { renderGenesView(); syncUrlParams(); }, 90);
    });
    document.getElementById("genes-search-clear").addEventListener("click", () => {
      state.genesQuery = "";
      state.genesPage = 1;
      genesSearch.focus();
      renderGenesView();
      syncUrlParams();
    });
    document.getElementById("genes-reset-filters").addEventListener("click", () => {
      state.genesQuery = "";
      state.genesBiotype = "all";
      state.genesStrand = "all";
      state.genesSort = "locus";
      state.genesGoOnly = false;
      state.genesSymbolOnly = false;
      state.genesPage = 1;
      renderGenesView();
      syncUrlParams();
    });
    document.getElementById("genes-load-all-btn").addEventListener("click", () => {
      state.genesScope = "all";
      state.genesPage = 1;
      syncUrlParams();
      ensureGenesLoaded("all");
    });
    document.getElementById("genes-export-tsv-btn").addEventListener("click", exportFilteredGenesTsv);
    document.getElementById("genes-biotype-filter").addEventListener("change", (e) => { state.genesBiotype = e.target.value; state.genesPage = 1; renderGenesView(); syncUrlParams(); });
    document.getElementById("genes-strand-filter").addEventListener("change", (e) => { state.genesStrand = e.target.value; state.genesPage = 1; renderGenesView(); });
    document.getElementById("genes-sort-select").addEventListener("change", (e) => { state.genesSort = e.target.value; state.genesPage = 1; renderGenesView(); });
    document.getElementById("genes-toggle-go").addEventListener("change", (e) => { state.genesGoOnly = e.target.checked; state.genesPage = 1; renderGenesView(); });
    document.getElementById("genes-toggle-symbol").addEventListener("change", (e) => { state.genesSymbolOnly = e.target.checked; state.genesPage = 1; renderGenesView(); });
    document.getElementById("genes-page-size").addEventListener("change", (e) => { state.genesPageSize = Number(e.target.value) || 50; state.genesPage = 1; renderGenesView(); });
    document.getElementById("genes-page-prev").addEventListener("click", () => {
      if (state.genesPage > 1) { state.genesPage -= 1; renderGenesView(); document.getElementById("genes-table").scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
    document.getElementById("genes-page-next").addEventListener("click", () => {
      const totalPages = Math.max(1, Math.ceil(state.genesFiltered.length / state.genesPageSize));
      if (state.genesPage < totalPages) { state.genesPage += 1; renderGenesView(); document.getElementById("genes-table").scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
    document.querySelectorAll("[data-genes-q], [data-genes-biotype]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const asm = chip.getAttribute("data-genes-asm");
        if (asm) state.genesScope = asm;
        if (chip.hasAttribute("data-genes-biotype")) {
          state.genesQuery = "";
          state.genesBiotype = chip.getAttribute("data-genes-biotype") || "all";
        } else {
          state.genesBiotype = "all";
          state.genesQuery = chip.getAttribute("data-genes-q") || "";
        }
        state.genesPage = 1;
        syncUrlParams();
        ensureGenesLoaded(state.genesScope);
      });
    });

    // Proteins tab controls
    let protsDebounce = null;
    const protsSearch = document.getElementById("proteins-search");
    protsSearch.addEventListener("input", () => {
      state.proteinsQuery = protsSearch.value;
      state.proteinsPage = 1;
      clearTimeout(protsDebounce);
      protsDebounce = setTimeout(() => { renderProteinsView(); syncUrlParams(); }, 90);
    });
    document.getElementById("proteins-search-clear").addEventListener("click", () => {
      state.proteinsQuery = "";
      state.proteinsPage = 1;
      protsSearch.focus();
      renderProteinsView();
      syncUrlParams();
    });
    document.getElementById("proteins-reset-filters").addEventListener("click", () => {
      state.proteinsQuery = "";
      state.checksumFilter = "";
      state.proteinsClass = "all";
      state.proteinsLen = "all";
      state.proteinsSort = "acc";
      state.proteinsGoOnly = false;
      state.proteinsPage = 1;
      renderProteinsView();
      syncUrlParams();
    });
    document.getElementById("proteins-load-all-btn").addEventListener("click", () => {
      state.proteinsScope = "all";
      state.proteinsPage = 1;
      syncUrlParams();
      ensureProteinsLoaded("all");
    });
    document.getElementById("proteins-export-tsv-btn").addEventListener("click", exportFilteredProteinsTsv);
    document.getElementById("proteins-export-faa-btn").addEventListener("click", exportFilteredProteinsFasta);
    document.getElementById("proteins-class-filter").addEventListener("change", (e) => { state.proteinsClass = e.target.value; state.proteinsPage = 1; renderProteinsView(); });
    document.getElementById("proteins-len-filter").addEventListener("change", (e) => { state.proteinsLen = e.target.value; state.proteinsPage = 1; renderProteinsView(); });
    document.getElementById("proteins-sort-select").addEventListener("change", (e) => { state.proteinsSort = e.target.value; state.proteinsPage = 1; renderProteinsView(); });
    document.getElementById("proteins-toggle-go").addEventListener("change", (e) => { state.proteinsGoOnly = e.target.checked; state.proteinsPage = 1; renderProteinsView(); });
    document.getElementById("proteins-page-size").addEventListener("change", (e) => { state.proteinsPageSize = Number(e.target.value) || 50; state.proteinsPage = 1; renderProteinsView(); });
    document.getElementById("proteins-page-prev").addEventListener("click", () => {
      if (state.proteinsPage > 1) { state.proteinsPage -= 1; renderProteinsView(); document.getElementById("proteins-table").scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
    document.getElementById("proteins-page-next").addEventListener("click", () => {
      const totalPages = Math.max(1, Math.ceil(state.proteinsFiltered.length / state.proteinsPageSize));
      if (state.proteinsPage < totalPages) { state.proteinsPage += 1; renderProteinsView(); document.getElementById("proteins-table").scrollIntoView({ behavior: "smooth", block: "start" }); }
    });
    document.querySelectorAll("[data-prots-q]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const asm = chip.getAttribute("data-prots-asm");
        if (asm) state.proteinsScope = asm;
        state.proteinsQuery = chip.getAttribute("data-prots-q") || "";
        state.checksumFilter = "";
        state.proteinsPage = 1;
        syncUrlParams();
        ensureProteinsLoaded(state.proteinsScope);
      });
    });

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && !document.getElementById("detail-drawer").hidden) {
        closeDrawer();
      } else if (
        evt.key === "/" &&
        ["genomes", "genes", "proteins"].includes(state.view) &&
        document.getElementById("detail-drawer").hidden &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
      ) {
        evt.preventDefault();
        if (state.view === "genes") genesSearch.focus();
        else if (state.view === "proteins") protsSearch.focus();
        else searchInput.focus();
      }
    });
  }

  function loadScriptBundle() {
    if (window.__OPENOOMYCETES_PORTAL_DATA__) {
      return Promise.resolve({
        data: window.__OPENOOMYCETES_PORTAL_DATA__,
        credits: window.__OPENOOMYCETES_CREDITS__ || [],
      });
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "./data/portal_bundle.js";
      script.async = true;
      script.onload = () => {
        if (window.__OPENOOMYCETES_PORTAL_DATA__) {
          resolve({
            data: window.__OPENOOMYCETES_PORTAL_DATA__,
            credits: window.__OPENOOMYCETES_CREDITS__ || [],
          });
        } else {
          reject(new Error("portal_bundle.js loaded without portal data"));
        }
      };
      script.onerror = () => reject(new Error("Could not load data/portal_bundle.js"));
      document.head.appendChild(script);
    });
  }

  async function init() {
    readUrlParams();
    try {
      let data = null;
      let credits = [];
      if (window.location.protocol === "file:") {
        const bundled = await loadScriptBundle();
        data = bundled.data;
        credits = bundled.credits;
      } else {
        try {
          const [resp, credResp] = await Promise.all([
            fetch("./data/portal_index.json", { cache: "no-store" }),
            fetch("./assets/images/CREDITS.json", { cache: "no-store" }).catch(() => null),
          ]);
          if (!resp.ok) throw new Error(`HTTP ${resp.status} while loading data/portal_index.json`);
          data = await resp.json();
          if (credResp && credResp.ok) credits = await credResp.json();
        } catch (fetchErr) {
          // Fallback to script bundle if fetch is blocked by origin/sandbox policy.
          const bundled = await loadScriptBundle().catch(() => {
            throw fetchErr;
          });
          data = bundled.data;
          credits = bundled.credits;
        }
      }
      state.data = data;
      state.credits = credits;
      state.refByAcc = new Map(state.data.ref_genomes.map((r) => [r.insdc_accession, r]));
      state.refseqByAcc = new Map((state.data.refseq?.assemblies || []).map((a) => [a.refseq_accession, a]));
      if (!state.refseqByAcc.has(state.genesScope) && state.genesScope !== "all") {
        state.genesScope = (state.data.refseq?.assemblies || [])[0]?.refseq_accession || "all";
      }
      if (!state.refseqByAcc.has(state.proteinsScope) && state.proteinsScope !== "all") {
        state.proteinsScope = (state.data.refseq?.assemblies || [])[0]?.refseq_accession || "all";
      }
      state.expandedNodes = new Set(BACKBONE_EXPAND);
      renderHeaderFooter();
      populateFacetDropdowns();
      populateGenesBiotypes();
      wireEvents();
      renderAll();
      renderGenesView();
      renderProteinsView();
      if (state.view === "genes") ensureGenesLoaded(state.genesScope);
      if (state.view === "proteins") ensureProteinsLoaded(state.proteinsScope);
    } catch (err) {
      const box = document.getElementById("load-error");
      box.hidden = false;
      box.textContent = `Could not load portal data (${err.message}). Run "python3 scripts/build_site.py" and serve the site locally with "python3 -m http.server 8766 -d site".`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
