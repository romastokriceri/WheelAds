(() => {
  const CACHE_PREFIX = "wheel-catalog-page-v5:";
  const CACHE_INDEX = "wheel-catalog-cache-index-v5";
  const INTEREST_KEY = "wheel-catalog-interest-v1";
  const PAGE_SIZE = 24;
  const MAX_CACHED_PAGES = 60;

  const itemsNode = document.getElementById("items");
  const searchNode = document.getElementById("search");
  const countNode = document.getElementById("count");
  const updatedNode = document.getElementById("updated");
  const refreshNode = document.getElementById("refresh");
  const radiusNav = document.getElementById("radius-filters");

  let seasonFilter = "all";
  let radiusFilter = null;
  let searchQuery = "";
  let priorities = [];
  let pages = new Map();
  let total = 0;
  let nextOffset = null;
  let busy = false;
  let autoPaused = false;
  let generation = 0;
  let debounceTimer;
  let activeRequest;
  let lastRadii = null;
  let lastUpdatedAt = "";
  let refreshKey = "";

  // ID, які вже були відмальовані — щоб не перезапускати анімацію появи.
  const shownIds = new Set();

  // tr() і window.wheelLang задаються в index.html (перемикач мови).
  const localeFor = () => (window.wheelLang === "de" ? "de-DE" : "ru-RU");

  const norm = (s) => String(s || "").toLocaleLowerCase("ru").replaceAll("ё", "е").trim();
  const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[c]));

  function seasonKind(value) {
    const v = norm(value);
    if (/winter|зим/.test(v)) return "winter";
    if (/sommer|summer|лет/.test(v)) return "summer";
    if (/ganzjahr|all.?season|всесез/.test(v)) return "allseason";
    return "unknown";
  }

  function radiusFromQuery(value) {
    const q = String(value || "");
    const marked = q.match(/(?:^|\b)(?:R|X|ZOLL)\s*(1[3-9]|2[0-4])\b/i);
    if (marked) return Number(marked[1]);
    const onlyRadius = q.trim().match(/^(1[3-9]|2[0-4])$/);
    return onlyRadius ? Number(onlyRadius[1]) : null;
  }

  function readInterest() {
    try { return JSON.parse(localStorage.getItem(INTEREST_KEY) || "{}"); }
    catch (_) { return {}; }
  }

  function rememberSearch(query, season, selectedRadius = null) {
    const radius = selectedRadius || radiusFromQuery(query);
    if (!radius) return;
    let kind = season;
    if (kind === "all") {
      const q = norm(query);
      kind = /winter|зим/.test(q) ? "winter" : /sommer|summer|лет/.test(q) ? "summer" : "";
    }
    if (kind && !["winter", "summer"].includes(kind)) return;
    const interest = readInterest();
    const key = `${kind || "all"}-${radius}`;
    interest[key] = Math.min(999, (Number(interest[key]) || 0) + 1);
    try { localStorage.setItem(INTEREST_KEY, JSON.stringify(interest)); } catch (_) {}
  }

  function makePriorities() {
    const defaults = seasonFilter === "winter"
      ? ["winter-16", "winter-18", "allseason-16", "allseason-18"]
      : seasonFilter === "summer"
        ? ["summer-16", "summer-18", "allseason-16", "allseason-18"]
        : ["winter-16", "winter-18", "summer-16", "summer-18", "allseason-16", "allseason-18"];
    const entries = Object.entries(readInterest())
      .filter(([key, count]) => /^(winter|summer|allseason|all)-(1[3-9]|2[0-4])$/.test(key) && Number(count) > 0)
      .filter(([key]) => seasonFilter === "all" || key.startsWith(`${seasonFilter}-`) || key.startsWith("allseason-") || key.startsWith("all-"))
      .sort((a, b) => Number(b[1]) - Number(a[1]));
    const learnedSpecific = entries.filter(([key]) => !key.startsWith("all-")).map(([key]) => key);
    const genericPrimary = entries.filter(([key]) => key.startsWith("all-")).map(([key]) => {
        const radius = key.split("-")[1];
        if (seasonFilter === "summer") return `summer-${radius}`;
        return `winter-${radius}`;
      });
    const genericSecondary = entries.filter(([key]) => key.startsWith("all-")).flatMap(([key]) => {
      const radius = key.split("-")[1];
      return seasonFilter === "winter" ? [`allseason-${radius}`]
        : seasonFilter === "summer" ? [`allseason-${radius}`]
          : [`summer-${radius}`, `allseason-${radius}`];
    });
    const selectedRadius = radiusFilter === null ? [] : seasonFilter === "all"
      ? [`winter-${radiusFilter}`, `summer-${radiusFilter}`, `allseason-${radiusFilter}`]
      : [`${seasonFilter}-${radiusFilter}`, `allseason-${radiusFilter}`];
    return [...new Set([...selectedRadius, ...learnedSpecific, ...genericPrimary, ...defaults, ...genericSecondary])].slice(0, 8);
  }

  function cacheKey(offset, prefs) {
    return CACHE_PREFIX + [seasonFilter, radiusFilter || "all", norm(searchQuery), prefs.join(","), offset].map(encodeURIComponent).join("|");
  }

  function readCachedPage(key) {
    try {
      const payload = JSON.parse(localStorage.getItem(key) || "null");
      if (payload) {
        const keys = JSON.parse(localStorage.getItem(CACHE_INDEX) || "[]").filter((entry) => entry.key !== key);
        keys.push({ key, savedAt: Date.now() });
        localStorage.setItem(CACHE_INDEX, JSON.stringify(keys));
      }
      return payload;
    }
    catch (_) { try { localStorage.removeItem(key); } catch (_) {} return null; }
  }

  function saveCachedPage(key, payload) {
    try {
      let keys = JSON.parse(localStorage.getItem(CACHE_INDEX) || "[]");
      keys = keys.filter((entry) => entry.key !== key);
      keys.push({ key, savedAt: Date.now() });
      while (keys.length > MAX_CACHED_PAGES) {
        const old = keys.shift();
        localStorage.removeItem(old.key);
      }
      localStorage.setItem(key, JSON.stringify(payload));
      localStorage.setItem(CACHE_INDEX, JSON.stringify(keys));
    } catch (_) { /* Storage quota: the catalog still works without client cache. */ }
  }

  function allLoadedItems() {
    const seen = new Set();
    const result = [];
    [...pages.keys()].sort((a, b) => a - b).forEach((offset) => {
      (pages.get(offset).items || []).forEach((item) => {
        const key = `${item.type}:${item.id}`;
        if (!seen.has(key)) { seen.add(key); result.push(item); }
      });
    });
    return result;
  }

  function rimSize(item) {
    const raw = String(item.size || "").trim().replace(/\s+/g, " ");
    const inch = String(item.zoll || "").match(/\d{2}/)?.[0] ||
      raw.match(/[x×]\s*(\d{2})\b/i)?.[1] || "";
    const width = raw.match(/(\d{1,2}(?:[.,]\d+)?)\s*J/i)?.[1];
    if (width && inch) return `${width.replace(".", ",")}J × ${inch}″`;
    if (inch && (!raw || raw.replace(/\D/g, "") === inch)) return `${inch}″`;
    if (inch) return `${raw} · ${inch}″`;
    return raw;
  }

  function itemCard(item, index) {
    const kind = seasonKind(item.season);
    const label = item.type === "felge" ? tr("labelRims") : kind === "winter" ? tr("labelWinter")
      : kind === "summer" ? tr("labelSummer") : kind === "allseason" ? tr("labelAllSeason") : tr("labelTyres");
    const tagClass = kind === "winter" ? "winter" : kind === "summer" ? "summer" : "";
    const title = [item.brand, item.model].filter(Boolean).join(" ") || (item.type === "felge" ? tr("nameRims") : tr("nameTyres"));
    const details = [item.season, item.dot ? `DOT ${item.dot}` : "", item.tread ? tr("tread", { n: item.tread }) : "",
      item.quantity ? tr("pcs", { n: item.quantity }) : "",
      item.type === "felge" && item.pcd ? `PCD ${item.pcd.replace(/x/i, "×")}` : "",
      item.type === "felge" && item.et ? `ET ${item.et}` : "",
      item.type === "felge" && item.dia ? `DIA ${item.dia.replace(".", ",")} mm` : "",
      item.type === "felge" && item.holes ? tr("holes", { n: item.holes }) : ""].filter(Boolean);
    const size = item.type === "felge" ? rimSize(item) : (item.size || "");

    const key = `${item.type}:${item.id}`;
    const isNew = !shownIds.has(key);
    shownIds.add(key);
    const style = isNew ? ` style="--i:${index % 12}"` : "";
    const cardClass = isNew ? "card" : "card is-seen";

    return `<article class="${cardClass}"${style}><div class="top"><span class="tag ${tagClass}">${label}</span><span class="id">№ ${esc(item.id)}</span></div><h2 class="title">${esc(title)}</h2><div class="size">${esc(size)}</div><div class="details">${details.map((x) => `<span class="detail">${esc(x)}</span>`).join("")}</div><div class="bottom"><span class="price">${esc(item.price || tr("priceOnRequest"))}</span><a class="open" href="/tire?id=${encodeURIComponent(item.id)}">${tr("more")}</a></div></article>`;
  }

  function setRefresh(key) {
    refreshKey = key || "";
    refreshNode.textContent = refreshKey ? tr(refreshKey) : "";
  }

  function render() {
    const loaded = allLoadedItems();
    itemsNode.setAttribute("aria-busy", String(busy));
    countNode.textContent = total > loaded.length ? tr("countShown", { a: loaded.length, b: total })
      : total === 1 ? tr("countOne") : tr("countMany", { n: total });

    const hasItems = loaded.length > 0;
    itemsNode.classList.toggle("has-items", hasItems);

    if (!loaded.length && !busy) {
      itemsNode.classList.remove("has-items");
      itemsNode.innerHTML = `<div class="empty">${tr("empty")}</div>`;
      return;
    }

    // Скелетон показуємо окремим блоком, поки немає жодного товару.
    if (!hasItems) {
      itemsNode.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }

    itemsNode.innerHTML = loaded.map((item, index) => itemCard(item, index)).join("") +
      (busy ? `<div class="loading" id="page-loading">${tr("loadingMore")}</div>` : "") +
      (nextOffset !== null ? (autoPaused
        ? `<button class="filter" id="retry-next" style="grid-column:1/-1;margin:8px auto">${tr("retry")}</button>`
        : '<div id="load-sentinel" aria-hidden="true"></div>') : "");
    if (nextOffset !== null) observeSentinel();
  }

  function updateUpdatedText() {
    if (!lastUpdatedAt) return;
    updatedNode.textContent = `${tr("updated")} ${new Date(lastUpdatedAt).toLocaleString(localeFor(), { dateStyle: "short", timeStyle: "short" })}`;
  }

  function showUpdated(payload) {
    if (!payload.updatedAt) return;
    lastUpdatedAt = payload.updatedAt;
    updateUpdatedText();
  }

  // Кнопки R показуємо лише для діаметрів, які реально є в наявності.
  function renderRadii(list) {
    lastRadii = list;
    const radii = list.map(Number).filter(Number.isFinite);
    const buttons = ['<button class="filter" data-radius="all" aria-pressed="' + (radiusFilter === null) + '">' + tr("radiusAny") + "</button>"]
      .concat(radii.map((r) => '<button class="filter" data-radius="' + r + '" aria-pressed="' + (radiusFilter === r) + '">R' + r + "</button>"));
    radiusNav.innerHTML = buttons.join("");
    // Обраного діаметра більше немає (наприклад, після зміни сезону) — скидаємо на «Любой».
    if (radiusFilter !== null && !radii.includes(radiusFilter)) {
      radiusFilter = null;
      applyFilters();
    }
  }

  function applyPage(offset, payload) {
    if (Array.isArray(payload.radii)) renderRadii(payload.radii);
    pages.set(offset, payload);
    total = Number(payload.total) || 0;
    if (offset === 0 || nextOffset === offset || nextOffset === null) nextOffset = payload.nextOffset;
    showUpdated(payload);
    setRefresh("");
    render();
  }

  function pageUrl(offset, prefs) {
    const params = new URLSearchParams({ season: seasonFilter, offset: String(offset), limit: String(PAGE_SIZE), p: prefs.join(",") });
    if (radiusFilter !== null) params.set("r", String(radiusFilter));
    if (searchQuery) params.set("q", searchQuery);
    return `/api/inventory?${params}`;
  }

  async function fetchPage(offset, prefs, token) {
    const key = cacheKey(offset, prefs);
    const controller = new AbortController();
    activeRequest = controller;
    const response = await fetch(pageUrl(offset, prefs), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (token !== generation) return;
    saveCachedPage(key, payload);
    applyPage(offset, payload);
  }

  async function resetAndLoad({ learnRadius = null, learnQuery = false } = {}) {
    if (activeRequest) activeRequest.abort();
    generation++;
    const token = generation;
    if (learnRadius !== null) rememberSearch(searchQuery, seasonFilter, learnRadius);
    else if (learnQuery) rememberSearch(searchQuery, seasonFilter);
    priorities = makePriorities();
    pages = new Map();
    total = 0;
    nextOffset = null;
    autoPaused = false;
    busy = true;
    shownIds.clear();
    itemsNode.setAttribute("aria-busy", "true");
    itemsNode.classList.remove("has-items");
    const cached = readCachedPage(cacheKey(0, priorities));
    if (cached) applyPage(0, cached);
    else {
      itemsNode.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
      countNode.textContent = tr("loading");
    }
    try {
      await fetchPage(0, priorities, token);
    } catch (error) {
      if (error.name === "AbortError") return;
      if (token !== generation) return;
      setRefresh(cached ? "staleNet" : "checkNet");
      if (!cached) itemsNode.innerHTML = `<div class="error">${tr("loadFailed")}</div>`;
      console.error("Inventory load failed", error);
    } finally {
      if (token === generation) {
        busy = false;
        render();
      }
    }
  }

  function applyFilters(options = {}) {
    clearTimeout(debounceTimer);
    searchQuery = searchNode.value.trim();
    resetAndLoad({ ...options, learnQuery: Boolean(searchQuery) && Boolean(options.learnQuery) });
  }

  async function loadNext() {
    if (busy || nextOffset === null) return;
    const offset = nextOffset;
    const token = generation;
    const prefs = priorities;
    busy = true;
    autoPaused = false;
    render();
    const cached = readCachedPage(cacheKey(offset, prefs));
    if (cached) applyPage(offset, cached);
    try {
      await fetchPage(offset, prefs, token);
    } catch (error) {
      if (error.name === "AbortError") return;
      if (token === generation) autoPaused = true;
      if (token === generation) setRefresh(cached ? "savedShown" : "nextFailed");
      console.error("Next inventory page failed", error);
    } finally {
      if (token === generation) { busy = false; render(); }
    }
  }

  let observer;
  function observeSentinel() {
    if (!("IntersectionObserver" in window)) {
      const sentinel = document.getElementById("load-sentinel");
      if (sentinel) sentinel.outerHTML = `<button class="filter" id="load-more" style="grid-column:1/-1;margin:8px auto">${tr("showMore")}</button>`;
      return;
    }
    if (!observer) observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadNext();
    }, { rootMargin: "500px 0px" });
    observer.disconnect();
    const sentinel = document.getElementById("load-sentinel");
    if (sentinel) observer.observe(sentinel);
  }

  // Викликається з index.html при зміні мови: перемальовує динамічні тексти.
  window.wheelCatalogRefresh = () => {
    if (lastRadii) renderRadii(lastRadii);
    updateUpdatedText();
    setRefresh(refreshKey);
    render();
  };

  document.querySelectorAll("[data-season]").forEach((button) => button.addEventListener("click", () => {
    seasonFilter = button.dataset.season;
    document.querySelectorAll("[data-season]").forEach((entry) => entry.setAttribute("aria-pressed", String(entry === button)));
    applyFilters();
  }));

  // Кнопки R створюються динамічно, тому слухаємо клік на контейнері.
  radiusNav.addEventListener("click", (event) => {
    const button = event.target.closest("[data-radius]");
    if (!button) return;
    radiusFilter = button.dataset.radius === "all" ? null : Number(button.dataset.radius);
    radiusNav.querySelectorAll("[data-radius]").forEach((entry) => entry.setAttribute("aria-pressed", String(entry === button)));
    applyFilters({ learnRadius: radiusFilter });
  });

  searchNode.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      searchQuery = searchNode.value.trim();
      resetAndLoad({ learnQuery: Boolean(searchQuery) });
    }, 320);
  });

  itemsNode.addEventListener("click", (event) => {
    if (event.target.closest("#load-more, #retry-next")) loadNext();
  });

  resetAndLoad();
})();
