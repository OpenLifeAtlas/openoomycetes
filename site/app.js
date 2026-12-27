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
  };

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

    if (tab === "overview") {
      state.view = "overview";
    } else if (tab === "ref") {
      state.view = "genomes";
      state.genomeSub = "ref";
    } else if (tab === "all" || tab === "genomes") {
      state.view = "genomes";
      state.genomeSub = "all";
    } else if (tab === "lit" || tab === "tree") {
      state.view = tab;
    } else if (q || taxid || checksum || clade || genus || tier || source || level) {
      // Federated search links from OpenLifeAtlas jump straight into Genomes.
      state.view = "genomes";
      state.genomeSub = "all";
    }
  }

  function syncUrlParams() {
    const params = new URLSearchParams();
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
    document.getElementById("nav-count-genomes").textContent = c.assemblies ?? 0;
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

    const html = `
      <div class="drawer-section"><div class="badge-stack">${tierBadge(tier)}${statusBadge(status)}<span class="badge badge-order">${esc(ref?.order || asm?.order)}</span><span class="badge badge-order">${esc(ref?.family || asm?.family)}</span>${asm?.assembly_source ? `<span class="badge ${isExternalSource(asm.assembly_source) ? "badge-ext" : "badge-insdc"}">${esc(asm.assembly_source_label || asm.assembly_source)}</span>` : ""}</div></div>
      <div class="drawer-section"><h3>Assembly QC &amp; compleasm completeness</h3>${qcHtml}</div>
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
        state.view = el.getAttribute("data-open-view");
        renderViews();
        syncUrlParams();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.view = btn.getAttribute("data-view");
        renderViews();
        syncUrlParams();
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
          state.view = tabs[nextIdx].getAttribute("data-view");
          renderViews();
          syncUrlParams();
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

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && !document.getElementById("detail-drawer").hidden) {
        closeDrawer();
      } else if (
        evt.key === "/" &&
        state.view === "genomes" &&
        document.getElementById("detail-drawer").hidden &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
      ) {
        evt.preventDefault();
        searchInput.focus();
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
      state.expandedNodes = new Set(BACKBONE_EXPAND);
      renderHeaderFooter();
      populateFacetDropdowns();
      wireEvents();
      renderAll();
    } catch (err) {
      const box = document.getElementById("load-error");
      box.hidden = false;
      box.textContent = `Could not load portal data (${err.message}). Run "python3 scripts/build_site.py" and serve the site locally with "python3 -m http.server 8766 -d site".`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
