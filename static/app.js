(function () {
  "use strict";

  /* ------------------------------------------------------------ helpers */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  }
  function norm(s) { return String(s || "").replace(/\s+/g, ""); }
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var LIST_TTL = 5 * 60 * 1000;
  var REPORT_TTL = 5 * 60 * 1000;
  /* ------------------------------------------------------------ api-client */
  // 所有 /api/* 调用只经过这里：request 统一 method/headers/JSON 解析/错误处理，
  // endpoints 按接口命名。服务端模式走 fetch；静态站点由构建产物里的
  // static-api.js 注册 capability adapter，界面用 api.can(...) 查询能力。
  var api = (function () {
    // 静态模式标记只在这里读一次，供能力默认值与适配器判断使用。
    var STATIC_SITE = !!window.AI_REPORT3_STATIC;
    var ADAPTER = window.AI_REPORT3_STATIC_ADAPTER || null;
    var CAPABILITY_NAMES = [
      "live-content", "read-state", "item-feedback", "favorites", "suggestions",
      "tag-edit", "tag-manage", "feedback-page", "feedback-delete", "generation", "ai-qa"
    ];
    var CAPABILITIES = {};
    CAPABILITY_NAMES.forEach(function (name) {
      CAPABILITIES[name] = !STATIC_SITE;
    });
    if (ADAPTER && ADAPTER.capabilities) {
      Object.keys(ADAPTER.capabilities).forEach(function (name) {
        CAPABILITIES[name] = !!ADAPTER.capabilities[name];
      });
    }

    function can(name) {
      return !!CAPABILITIES[name];
    }

    function apiError(status, message, code) {
      var err = new Error(message || "请求失败");
      err.status = status;
      if (code) err.code = code;
      return err;
    }

    function requestError(res, data, opts) {
      var serverMessage = data && typeof data.error === "string" ? data.error : "";
      var fallback = opts.errorMessage || "请求失败";
      var message = opts.preferServerError !== false && serverMessage
        ? serverMessage
        : fallback + "（" + res.status + "）";
      return apiError(res.status, message, data && data.code);
    }

    // 唯一发 fetch 的地方：统一 cache、JSON body/header、JSON 解析与错误处理。
    async function request(path, opts) {
      opts = opts || {};
      var method = (opts.method || "GET").toUpperCase();
      var init = { method: method, cache: "no-store" };
      if (opts.body !== undefined) {
        init.headers = { "Content-Type": "application/json" };
        init.body = JSON.stringify(opts.body);
      }
      if (opts.headers) init.headers = Object.assign({}, init.headers || {}, opts.headers);
      var res;
      try {
        res = await fetch(path, init);
      } catch (e) {
        throw apiError(0, "网络异常，请稍后重试", "network");
      }
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw requestError(res, data, opts);
      return data;
    }

    function withNotFound(promise, message) {
      return promise.catch(function (err) {
        if (err && err.status === 404) {
          err.message = message;
          err.notFound = true;
        }
        throw err;
      });
    }

    // HTTP 传输：接口名 → 路径/方法；静态适配器实现同名方法。
    var http = {
      listReports: function () {
        return request("/api/reports", {
          errorMessage: "获取日报列表失败", preferServerError: false
        }).then(function (data) { return data.reports || []; });
      },
      listWeeklies: function () {
        return request("/api/weeklies", {
          errorMessage: "获取周报列表失败", preferServerError: false
        }).then(function (data) { return data.weeklies || []; });
      },
      getReport: function (date) {
        return withNotFound(
          request("/api/report/" + encodeURIComponent(date), {
            errorMessage: "读取日报失败", preferServerError: false
          }).then(function (data) { return data.report; }),
          "没有这一期日报"
        );
      },
      getWeekly: function (date) {
        return withNotFound(
          request("/api/weekly/" + encodeURIComponent(date), {
            errorMessage: "读取周报失败", preferServerError: false
          }).then(function (data) { return data.report; }),
          "没有这一期周报"
        );
      },
      getTags: function () {
        return request("/api/tags", { errorMessage: "获取标签失败", preferServerError: false });
      },
      setRead: function (payload) {
        return request("/api/read", { method: "POST", body: payload, errorMessage: "切换失败" });
      },
      addFeedback: function (payload, errorMessage) {
        return request("/api/feedback", {
          method: "POST", body: payload, errorMessage: errorMessage || "提交失败"
        });
      },
      deleteFeedback: function (payload, errorMessage) {
        return request("/api/feedback", {
          method: "DELETE", body: payload, errorMessage: errorMessage || "撤销失败"
        });
      },
      setFavorite: function (payload, errorMessage) {
        return request("/api/favorites", {
          method: "POST", body: payload, errorMessage: errorMessage || "操作失败"
        });
      },
      getFavorites: function () {
        return request("/api/favorites", {
          errorMessage: "获取收藏失败", preferServerError: false
        }).then(function (data) {
          return Array.isArray(data.favorites) ? data.favorites : [];
        });
      },
      tagAction: function (payload, errorMessage) {
        return request("/api/tags", {
          method: "POST", body: payload, errorMessage: errorMessage || "操作失败"
        });
      },
      saveItemTags: function (payload, errorMessage) {
        return request("/api/tags/item", {
          method: "POST", body: payload, errorMessage: errorMessage || "保存失败"
        });
      },
      getFeedbackSummary: function () {
        return request("/api/feedback/summary", {
          errorMessage: "获取反馈汇总失败", preferServerError: false
        });
      },
      getGeneration: function (limit) {
        return request("/api/generation?limit=" + encodeURIComponent(limit || 10), {
          errorMessage: "读取生成台账失败", preferServerError: false
        });
      },
      search: function (params) {
        params = params || {};
        var parts = [];
        Object.keys(params).forEach(function (key) {
          var value = params[key];
          if (value === undefined || value === null || value === "") return;
          if (Array.isArray(value)) value = value.join(",");
          parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value)));
        });
        return request("/api/search?" + parts.join("&"), {
          errorMessage: "搜索失败", preferServerError: false
        });
      },
      ask: function (payload) {
        return request("/api/ask", {
          method: "POST", body: payload, errorMessage: "AI 问答失败"
        });
      }
    };

    var endpoints = {};
    Object.keys(http).forEach(function (name) {
      endpoints[name] = function () {
        var target = ADAPTER || http;
        if (typeof target[name] !== "function") {
          return Promise.reject(apiError(501, "只读站点不支持此操作", "unsupported"));
        }
        return target[name].apply(target, arguments);
      };
    });

    return { can: can, request: request, endpoints: endpoints };
  })();

  function cnDate(dateStr) {
    var m = DATE_RE.exec(dateStr || "");
    if (!m) return dateStr || "";
    return m[1] + " 年 " + Number(m[2]) + " 月 " + Number(m[3]) + " 日";
  }
  function shortCn(dateStr) {
    var m = DATE_RE.exec(dateStr || "");
    if (!m) return dateStr || "";
    return Number(m[2]) + " 月 " + Number(m[3]) + " 日";
  }
  function monthCn(ym) {
    var p = String(ym).split("-");
    return p[0] + " 年 " + Number(p[1]) + " 月";
  }
  // 顶栏日期：紧凑写法，例如 12月10日。
  function chipDate(dateStr) {
    var m = DATE_RE.exec(dateStr || "");
    if (!m) return dateStr || "";
    return Number(m[2]) + "月" + Number(m[3]) + "日";
  }
  // 与今天的自然日差：0=今天，1=昨天，2=前天（按本地日历日计算）。
  function daysAgo(dateStr) {
    var m = DATE_RE.exec(dateStr || "");
    if (!m) return null;
    var then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((today - then) / 86400000);
  }
  function latestDailyDate() {
    var latest = "";
    (state.reports || []).forEach(function (r) {
      if (r && r.date && r.date > latest) latest = r.date;
    });
    return latest;
  }
  function relDayLabel(dateStr) {
    // 最新一期通常就是昨天那期，标「最新」而不是「昨天」，避免读起来像过期提醒。
    if (dateStr && dateStr === latestDailyDate()) return "最新";
    if (daysAgo(dateStr) === 2) return "前天";
    return "";
  }

  /* ------------------------------------------------------------ state */
  var state = {
    reports: [],
    reportsAt: 0,
    report: null,
    reportAt: 0,
    weeklies: [],
    weekliesAt: 0,
    weekly: null,
    weeklyAt: 0,
    route: { view: "report", date: null },
    sidebarScope: "daily",
    feedback: [],
    feedbackMap: {},
    usefulMap: {},
    feedbackSummary: null,
    feedbackSummaryAt: 0,
    feedbackType: "all",
    feedbackKind: "all",
    presetTags: [],
    presetDeleted: [],
    presetTagsAt: 0,
    renamingTag: null,
    tagColorOpen: null,
    readMap: {},
    favorites: [],
    favoriteMap: {},
    theme: "light",
    actionsAlign: "right",
    keepSidebarOpen: false,
    filter: "",
    archiveFilter: "",
    pendingJump: null,
    jumpTerms: null,
    listSeq: 0,
    renderSeq: 0,
    tagFilter: { include: [], exclude: [] },
    scrollTimer: 0,
    sidebarSwipe: null
  };

  var els = {};

  /* ------------------------------------------------------------ theme */
  function applyTheme(theme, persist) {
    state.theme = theme === "dark" ? "dark" : "light";
    var html = document.documentElement;
    html.setAttribute("data-theme", state.theme);
    html.style.colorScheme = state.theme;
    var meta = document.getElementById("metaTheme");
    if (meta) meta.setAttribute("content", state.theme === "dark" ? "#151517" : "#ffffff");
    if (persist) {
      try { localStorage.setItem("ai-report3-theme", state.theme); } catch (e) { /* ignore */ }
    }
  }
  function initTheme() {
    state.theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    applyTheme(state.theme, false);
  }
  function toggleTheme() {
    applyTheme(state.theme === "dark" ? "light" : "dark", true);
  }

  /* ------------------------------------------------------------ display prefs */
  var ACTIONS_ALIGN_KEY = "ai-report3-actions-align-v1";

  // 条目按钮（有用 / 不感兴趣 / 收藏 / 分享）默认靠右，可切换为靠左；prefs.js 在首屏前先套用一次。
  function applyActionsAlign(align, persist) {
    state.actionsAlign = align === "left" ? "left" : "right";
    document.documentElement.setAttribute("data-actions-align", state.actionsAlign);
    $$("#alignSeg [data-align]").forEach(function (btn) {
      var on = btn.getAttribute("data-align") === state.actionsAlign;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (persist) {
      try { localStorage.setItem(ACTIONS_ALIGN_KEY, state.actionsAlign); } catch (e) { /* ignore */ }
    }
  }

  function initActionsAlign() {
    var initial = document.documentElement.getAttribute("data-actions-align");
    applyActionsAlign(initial === "left" ? "left" : "right", false);
  }

  function setActionsAlign(align) {
    applyActionsAlign(align, true);
    toast(align === "left" ? "条目按钮已改为靠左" : "条目按钮已改为靠右");
  }

  /* ------------------------------------------------------------ reading prefs */
  var TAG_FILTER_KEY = "ai-report3-tag-filter-v1";

  function loadTagFilter() {
    try {
      var raw = localStorage.getItem(TAG_FILTER_KEY);
      if (!raw) return;
      var obj = JSON.parse(raw) || {};
      state.tagFilter.include = Array.isArray(obj.include) ? obj.include.map(String).filter(Boolean) : [];
      state.tagFilter.exclude = Array.isArray(obj.exclude) ? obj.exclude.map(String).filter(Boolean) : [];
    } catch (e) { /* ignore */ }
  }

  function saveTagFilter() {
    try {
      localStorage.setItem(TAG_FILTER_KEY, JSON.stringify(state.tagFilter));
    } catch (e) { /* ignore */ }
  }

  function tagFilterOn() {
    return state.tagFilter.include.length > 0 || state.tagFilter.exclude.length > 0;
  }

  function tagFilterMode(name) {
    if (state.tagFilter.include.indexOf(name) >= 0) return "include";
    if (state.tagFilter.exclude.indexOf(name) >= 0) return "exclude";
    return "";
  }

  function setTagFilterMode(name, mode) {
    var include = state.tagFilter.include.filter(function (t) { return t !== name; });
    var exclude = state.tagFilter.exclude.filter(function (t) { return t !== name; });
    if (mode === "include") include.push(name);
    if (mode === "exclude") exclude.push(name);
    state.tagFilter = { include: include, exclude: exclude };
    saveTagFilter();
    applyTagFilter();
  }

  function clearTagFilter() {
    state.tagFilter = { include: [], exclude: [] };
    saveTagFilter();
    applyTagFilter();
  }

  function publicBase() {
    var meta = document.querySelector('meta[name="report-public-base"]');
    var raw = (meta && meta.getAttribute("content")) || window.AI_REPORT3_PUBLIC_BASE || "";
    return String(raw || "").trim();
  }

  function scrollStoreKey(kind, date) {
    return "ai-report3-scroll-" + kind + "-" + date;
  }

  var SCROLL_TTL_MS = 3 * 24 * 60 * 60 * 1000;

  function clearReadingPosition(kind, date) {
    try { localStorage.removeItem(scrollStoreKey(kind, date)); } catch (e) { /* ignore */ }
  }

  /* 读出的位置已过期（超过 3 天）、不是新格式或数值无效时清除并返回 0，让用户从头读。 */
  function readReadingPosition(kind, date) {
    var raw = null;
    try { raw = localStorage.getItem(scrollStoreKey(kind, date)); } catch (e) { return 0; }
    if (!raw) return 0;
    var saved = null;
    try { saved = JSON.parse(raw); } catch (e) { saved = null; }
    if (!saved || typeof saved !== "object" || typeof saved.ts !== "number" ||
        typeof saved.y !== "number" || !isFinite(saved.y) || saved.y <= 0 ||
        Date.now() - saved.ts > SCROLL_TTL_MS) {
      clearReadingPosition(kind, date);
      return 0;
    }
    return saved.y;
  }

  function saveReadingPosition() {
    var view = state.route.view;
    if (view !== "report" && view !== "weekly") return;
    var kind = view === "weekly" ? "weekly" : "daily";
    var doc = view === "weekly" ? state.weekly : state.report;
    if (!doc || doc.date !== state.route.date) return;
    /* 已读的期不再记录位置，下次打开从头开始。 */
    if (isRead(doc.date, kind)) return;
    var key = scrollStoreKey(kind, doc.date);
    var y = Math.round(window.scrollY || window.pageYOffset || 0);
    try {
      if (y > 80) localStorage.setItem(key, JSON.stringify({ y: y, ts: Date.now() }));
      else localStorage.removeItem(key);
    } catch (e) { /* ignore */ }
  }

  function restoreReadingPosition(kind, date) {
    if (isRead(date, kind)) {
      clearReadingPosition(kind, date);
      return;
    }
    var y = readReadingPosition(kind, date);
    if (y > 120) {
      window.scrollTo(0, y);
      updateProgress();
    }
  }

  function updateProgress() {
    var bar = els.readingProgress;
    if (!bar) return;
    var view = state.route.view;
    if (view !== "report" && view !== "weekly") {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    var total = document.documentElement.scrollHeight - window.innerHeight;
    var pct = total > 0 ? Math.min(100, Math.max(0, (window.scrollY / total) * 100)) : 0;
    bar.style.setProperty("--reading-progress", pct.toFixed(1) + "%");
  }

  /* ------------------------------------------------------------ tag filter */
  var TAGGED_SECTION_KINDS = { domestic: 1, international: 1, generic: 1, hotspots: 1, headlines: 1 };

  function issueTags(d) {
    var counts = {};
    var order = [];
    (d.sections || []).forEach(function (s) {
      if (!TAGGED_SECTION_KINDS[s.kind]) return;
      (s.items || []).forEach(function (it) {
        (it.tags || []).forEach(function (raw) {
          var t = String(raw || "").trim();
          if (!t) return;
          if (!counts[t]) { counts[t] = 0; order.push(t); }
          counts[t] += 1;
        });
      });
    });
    state.tagFilter.include.concat(state.tagFilter.exclude).forEach(function (t) {
      if (!counts[t]) { counts[t] = 0; order.push(t); }
    });
    return order.map(function (name) {
      return { name: name, count: counts[name] };
    }).sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name, "zh");
    });
  }

  function tagRowHTML(tag) {
    var mode = tagFilterMode(tag.name);
    return (
      '<div class="tf-row" data-tag="' + esc(tag.name) + '">' +
      '<span class="tf-name">' + esc(tag.name) +
      (tag.count ? '<i>' + tag.count + "</i>" : '<i class="zero">0</i>') + "</span>" +
      '<span class="tf-seg">' +
      '<button type="button" class="tf-btn inc' + (mode === "include" ? " is-on" : "") + '"' +
      ' data-tf-mode="include" aria-pressed="' + (mode === "include" ? "true" : "false") + '">只看</button>' +
      '<button type="button" class="tf-btn exc' + (mode === "exclude" ? " is-on" : "") + '"' +
      ' data-tf-mode="exclude" aria-pressed="' + (mode === "exclude" ? "true" : "false") + '">排除</button>' +
      "</span></div>"
    );
  }

  function tagFilterSheetHTML(tags) {
    return (
      '<div class="tf-sheet" id="tagFilterSheet" hidden>' +
      '<div class="tf-backdrop" data-tf-close></div>' +
      '<div class="tf-panel" role="dialog" aria-modal="true" aria-labelledby="tfTitle">' +
      '<div class="tf-head"><strong id="tfTitle">标签筛选</strong>' +
      '<button type="button" class="tf-close" data-tf-close aria-label="关闭">×</button></div>' +
      '<p class="tf-hint">「只看」只显示含该标签的条目；「排除」隐藏含该标签的条目。设置会记住，日报与周报通用。</p>' +
      '<div class="tf-list">' + (tags.length ? tags.map(tagRowHTML).join("") : '<p class="tf-empty">这一期还没有标签。</p>') + "</div>" +
      '<div class="tf-foot"><button type="button" class="tf-clear-all" data-tf-clear>清除全部</button>' +
      '<button type="button" class="btn primary" data-tf-close>完成</button></div>' +
      "</div></div>"
    );
  }

  function tagFilterBarHTML(d) {
    var tags = issueTags(d);
    if (!tags.length) return "";
    return (
      '<div class="tag-filter-bar" id="tagFilterBar">' +
      '<button type="button" class="tf-open" data-tf-open aria-haspopup="dialog">' +
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M6 10h8M8.5 15h3"/></svg>标签筛选</button>' +
      '<span class="tf-stat" id="tfStat"></span>' +
      '<button type="button" class="tf-bar-clear" data-tf-clear hidden>清除</button>' +
      "</div>" + tagFilterSheetHTML(tags)
    );
  }

  function itemVisibleByTags(tags) {
    var include = state.tagFilter.include;
    var exclude = state.tagFilter.exclude;
    var names = tags || [];
    var i;
    for (i = 0; i < exclude.length; i += 1) {
      if (names.indexOf(exclude[i]) >= 0) return false;
    }
    if (!include.length) return true;
    for (i = 0; i < include.length; i += 1) {
      if (names.indexOf(include[i]) >= 0) return true;
    }
    return false;
  }

  function applyTagFilter() {
    var doc = currentDoc();
    if (!doc) return;
    if (!$("#tagFilterBar")) return;
    var blocks = $$("#docBody .item-block");
    var shown = 0;
    blocks.forEach(function (el) {
      var tags = [];
      try { tags = JSON.parse(el.getAttribute("data-tags") || "[]"); } catch (e) { tags = []; }
      var show = itemVisibleByTags(tags);
      el.style.display = show ? "" : "none";
      if (show) shown += 1;
    });
    $$("#docBody section.sec").forEach(function (sec) {
      var items = $$(".item-block", sec);
      if (!items.length) return;
      var any = items.some(function (el) { return el.style.display !== "none"; });
      sec.style.display = any ? "" : "none";
    });
    var stat = $("#tfStat");
    if (stat) {
      if (!tagFilterOn()) stat.textContent = "全部 " + blocks.length + " 条";
      else if (!shown) stat.textContent = "没有匹配条目，点「清除」恢复";
      else stat.textContent = "显示 " + shown + " / " + blocks.length + " 条";
    }
    var bar = $("#tagFilterBar");
    if (bar) bar.classList.toggle("is-active", tagFilterOn());
    var clear = $("#tagFilterBar [data-tf-clear]");
    if (clear) clear.hidden = !tagFilterOn();
    $$("#tagFilterSheet .tf-row").forEach(function (row) {
      var mode = tagFilterMode(row.getAttribute("data-tag"));
      $$(".tf-btn", row).forEach(function (btn) {
        var on = btn.getAttribute("data-tf-mode") === mode;
        btn.classList.toggle("is-on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
    });
  }

  // 底部弹层开关共用一份显隐/遮罩逻辑；具体弹层由各自 widget 调用。
  function setSheetOpen(sheet, open) {
    if (!sheet) return;
    sheet.hidden = !open;
    document.body.classList.toggle("tf-sheet-open", !!open);
  }

  function openTagFilterSheet() {
    setSheetOpen($("#tagFilterSheet"), true);
  }

  function closeTagFilterSheet() {
    setSheetOpen($("#tagFilterSheet"), false);
  }

  function openDisplaySheet() {
    var sheet = $("#displaySheet");
    if (!sheet) return;
    setSheetOpen(sheet, true);
    var on = $("#alignSeg .is-on");
    if (on) { try { on.focus({ preventScroll: true }); } catch (e) { on.focus(); } }
  }

  function closeDisplaySheet() {
    setSheetOpen($("#displaySheet"), false);
  }

  var displaySheetWidget = {
    open: openDisplaySheet,
    close: closeDisplaySheet,
    attach: function () {
      if (els.btnDisplay) els.btnDisplay.addEventListener("click", displaySheetWidget.open);
      $$("#displaySheet [data-display-close]").forEach(function (el) {
        el.addEventListener("click", displaySheetWidget.close);
      });
    }
  };

  /* ------------------------------------------------------------ data */
  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  function parseHash() {
    var h = (location.hash || "").replace(/^#\/?/, "");
    if (h === "archive" || h === "weeklies" || h === "about" || h === "tags" || h === "feedback" || h === "favorites") return { view: h, date: null };
    var w = h.match(/^weekly(?:\/(\d{4}-\d{2}-\d{2})(?:\/item\/([^/]+))?)?$/);
    if (w) return { view: "weekly", date: w[1] || null, item: w[2] ? safeDecode(w[2]) : null };
    var m = h.match(/^date\/(\d{4}-\d{2}-\d{2})(?:\/item\/([^/]+))?$/);
    if (m) return { view: "report", date: m[1], item: m[2] ? safeDecode(m[2]) : null };
    return { view: "report", date: null };
  }

  function itemHash(kind, date, itemId) {
    var base = kind === "weekly" ? "#/weekly/" : "#/date/";
    return base + date + "/item/" + encodeURIComponent(itemId);
  }

  /* ------------------------------------------------------------ report lifecycle */
  // 日报（daily）与周报（weekly）的列表/正文/归档生命周期只有一份实现，按 kind 参数化；
  // 差异（路由 hash、接口、文案、周标签）集中在 KINDS 配置里。
  var reports = (function () {
    var KINDS = {
      daily: {
        view: "report",
        listKey: "reports",
        listAtKey: "reportsAt",
        docKey: "report",
        docAtKey: "reportAt",
        listEndpoint: "listReports",
        docEndpoint: "getReport",
        hashBase: "#/date/",
        archiveHash: "#/archive",
        archiveTitle: "全部日报",
        archiveDocTitle: "全部日报 · AI 日报",
        subUnit: " 条要点",
        subNote: "",
        filterPlaceholder: "筛选日期或标题…",
        filterLabel: "筛选日报",
        emptyRows: function () { return "没有匹配的日报。"; },
        rowTitle: function (r) {
          return esc((r.title || "AI 领域日报").replace(/\s*·\s*\d{4}.*$/, "")) +
            " · " + esc(r.weekday || "");
        },
        rowMeta: function (r) { return r.itemCount + " 条 · 约 " + r.readingMinutes + " 分钟"; },
        notFoundContext: function () { return "没有这一期"; },
        notFoundHasDate: true,
        notFoundTitle: "没有这一期 · AI 日报",
        notFoundHeading: "没有这一期",
        notFoundText: function (date) { return esc(cnDate(date)) + " 的日报不存在，可能还没生成。"; },
        docContext: function (d) { return d.weekday || ""; },
        docContextHasDate: true,
        jumpToast: "这条内容可能已调整，已打开本期日报"
      },
      weekly: {
        view: "weekly",
        listKey: "weeklies",
        listAtKey: "weekliesAt",
        docKey: "weekly",
        docAtKey: "weeklyAt",
        listEndpoint: "listWeeklies",
        docEndpoint: "getWeekly",
        hashBase: "#/weekly/",
        archiveHash: "#/weeklies",
        archiveTitle: "全部周报",
        archiveDocTitle: "全部周报 · AI 周报",
        subUnit: " 条热点",
        subNote: "。周报独立检索每周热门动态，不复述日报。",
        filterPlaceholder: "筛选日期、周区间或标题…",
        filterLabel: "筛选周报",
        emptyRows: function () {
          return state.weeklies.length
            ? "没有匹配的周报。"
            : "还没有周报。每周六的定时任务生成后会自动出现在这里。";
        },
        rowTitle: function (r) { return esc(r.weekLabel || r.title || ""); },
        rowMeta: function (r) { return r.itemCount + " 条热点 · 约 " + r.readingMinutes + " 分钟"; },
        notFoundContext: function (date) { return cnDate(date) + " · 周报"; },
        notFoundHasDate: false,
        notFoundTitle: "没有这一期周报 · AI 周报",
        notFoundHeading: "没有这一期周报",
        notFoundText: function (date) { return esc(cnDate(date)) + " 所在周的周报不存在，可能还没生成。"; },
        docContext: function (d) { return (d.weekLabel || cnDate(d.date)) + " · 周报"; },
        docContextHasDate: false,
        jumpToast: "这条内容可能已调整，已打开本期周报"
      }
    };

    function cfg(kind) {
      return kind === "weekly" ? KINDS.weekly : KINDS.daily;
    }

    async function list(kind, force) {
      var c = cfg(kind);
      var rows = state[c.listKey];
      if (!force && rows.length && Date.now() - state[c.listAtKey] < LIST_TTL) return rows;
      rows = await api.endpoints[c.listEndpoint]();
      state[c.listKey] = rows;
      rows.forEach(function (r) {
        if (r && r.date) state.readMap[readKey(r.date, kind)] = r.read === true;
      });
      state[c.listAtKey] = Date.now();
      return rows;
    }

    async function ensure(kind) {
      var c = cfg(kind);
      if (!state[c.listKey].length || Date.now() - state[c.listAtKey] > LIST_TTL) {
        await list(kind, true);
      }
    }

    function loadDoc(kind, date, force) {
      var c = cfg(kind);
      var doc = state[c.docKey];
      if (!force && doc && doc.date === date && Date.now() - state[c.docAtKey] < REPORT_TTL) {
        return Promise.resolve(doc);
      }
      return api.endpoints[c.docEndpoint](date);
    }

    function docHTML(kind, d) {
      return (
        '<div class="doc">' +
        '<div class="doc-body">' +
        '<article class="markdown" id="docBody">' + markdownHTML(d, { feedback: true }) + "</article>" +
        suggestionBoxHTML(kind) +
        footerHTML(d, kind) +
        "</div></div>"
      );
    }

    function filtered(kind) {
      var c = cfg(kind);
      var source = state[c.listKey];
      var q = (state.archiveFilter || "").trim().toLowerCase();
      if (!q) return source;
      return source.filter(function (r) {
        return r.date.indexOf(q) >= 0 ||
          (r.title || "").toLowerCase().indexOf(q) >= 0 ||
          (r.lead || "").toLowerCase().indexOf(q) >= 0 ||
          (r.weekLabel || "").toLowerCase().indexOf(q) >= 0;
      });
    }

    function rowsHTML(kind, rows) {
      var c = cfg(kind);
      if (!rows.length) return '<p class="page-empty">' + c.emptyRows() + "</p>";
      var groups = {};
      rows.forEach(function (r) {
        var m = r.date.slice(0, 7);
        (groups[m] = groups[m] || []).push(r);
      });
      return Object.keys(groups).sort().reverse().map(function (m) {
        var lis = groups[m].map(function (r) {
          return (
            '<a class="archive-row" href="' + c.hashBase + r.date + '">' +
            '<span class="archive-date">' + readDotHTML("archive-dot", r.date, kind) + r.date + "</span>" +
            '<span class="archive-title">' + c.rowTitle(r) + "</span>" +
            '<span class="archive-meta">' + c.rowMeta(r) + "</span>" +
            "</a>"
          );
        }).join("");
        return '<div class="month-title">' + monthCn(m) + " · " + groups[m].length + " 期</div>" +
          '<div class="archive-list">' + lis + "</div>";
      }).join("");
    }

    function filteredListHTML(kind) {
      return rowsHTML(kind, filtered(kind));
    }

    function pageHTML(kind) {
      var c = cfg(kind);
      var source = state[c.listKey];
      var total = source.reduce(function (a, r) { return a + r.itemCount; }, 0);
      var first = source[source.length - 1];
      var last = source[0];
      var range = first && last ? first.date + " — " + last.date : "";
      return (
        '<div class="page">' +
        "<h1>" + c.archiveTitle + "</h1>" +
        '<p class="page-sub">' + source.length + " 期 · " + total + c.subUnit +
        (range ? " · " + range : "") + c.subNote + "</p>" +
        '<div class="page-search">' +
        '<svg class="search-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5"/><path d="m13 13 4 4"/></svg>' +
        '<input id="archiveFilter" type="search" placeholder="' + c.filterPlaceholder +
        '" autocomplete="off" aria-label="' + c.filterLabel + '" />' +
        "</div>" +
        '<div id="archiveBody">' + rowsHTML(kind, source) + "</div>" +
        "</div>"
      );
    }

    async function renderDoc(kind, date, force) {
      var c = cfg(kind);
      var seq = ++state.renderSeq;
      var doc = state[c.docKey];
      var cached = doc && doc.date === date && Date.now() - state[c.docAtKey] < REPORT_TTL;
      if (!cached || force) showSkeleton();
      var d;
      try {
        d = await loadDoc(kind, date, force);
      } catch (err) {
        if (seq !== state.renderSeq) return;
        if (err.notFound) {
          state.pendingJump = null;
          setContext(c.notFoundContext(date), c.notFoundHasDate ? date : undefined);
          document.title = c.notFoundTitle;
          showState(c.notFoundHeading, c.notFoundText(date),
            '<div class="state-actions"><a class="btn" href="' + c.archiveHash + '">' + c.archiveTitle + "</a></div>");
          renderIssueList();
          return;
        }
        state.pendingJump = null;
        showError(err);
        return;
      }
      if (seq !== state.renderSeq) return;
      state[c.docKey] = d;
      state[c.docAtKey] = Date.now();
      setRead(d.date, d.read === true, kind);
      state.feedback = Array.isArray(d.feedback) ? d.feedback.slice() : [];
      syncFeedbackMap();
      state.favorites = Array.isArray(d.favorites) ? d.favorites.slice() : [];
      syncFavoriteMap();

      document.title = d.title;
      setContext(c.docContext(d), c.docContextHasDate ? d.date : undefined);
      els.main.innerHTML = docHTML(kind, d);
      renderIssueList();
      applyTagFilter();
      if (state.route.item) {
        requestAnimationFrame(function () {
          if (!jumpToItemId(state.route.item, false)) toast(c.jumpToast);
        });
      } else {
        restoreReadingPosition(kind, d.date);
      }
      updateProgress();

      if (state.pendingJump) {
        var jump = state.pendingJump;
        state.pendingJump = null;
        requestAnimationFrame(function () { jumpTo(jump); });
      }
    }

    async function renderArchive(kind) {
      var c = cfg(kind);
      if (!state[c.listKey].length || Date.now() - state[c.listAtKey] > LIST_TTL) {
        showSkeleton();
        try { await list(kind, true); } catch (err) { showError(err); return; }
      }
      document.title = c.archiveDocTitle;
      setContext(c.archiveTitle + " · " + state[c.listKey].length + " 期");
      els.main.innerHTML = pageHTML(kind);
      state.archiveFilter = "";
      renderIssueList();
    }

    async function openDoc(kind, next) {
      var c = cfg(kind);
      state.sidebarScope = kind;
      if (kind === "weekly") {
        showSkeleton();
        try { await ensure(kind); } catch (err) { showError(err); return; }
      } else if (!state[c.listKey].length || Date.now() - state[c.listAtKey] > LIST_TTL) {
        showSkeleton();
        try { await list(kind, true); } catch (err) { showError(err); return; }
      }
      var date = next.date || (state[c.listKey][0] && state[c.listKey][0].date);
      if (!date) {
        if (kind === "weekly") {
          showWeeklyEmpty();
          renderIssueList();
        } else {
          showEmpty();
        }
        return;
      }
      if (!next.date) {
        try { history.replaceState(null, "", c.hashBase + date); } catch (e) { /* ignore */ }
        state.route = { view: c.view, date: date };
      }
      await renderDoc(kind, date);
    }

    async function refresh(kind) {
      var c = cfg(kind);
      var doc = state[c.docKey];
      var date = state.route.date || (doc && doc.date);
      if (!date) return;
      state[c.docAtKey] = 0;
      await renderDoc(kind, date, true);
    }

    return {
      list: list,
      ensure: ensure,
      renderDoc: renderDoc,
      renderArchive: renderArchive,
      openDoc: openDoc,
      refresh: refresh,
      filteredListHTML: filteredListHTML
    };
  })();

  function readKey(date, kind) {
    return (kind === "weekly" ? "weekly:" : "daily:") + date;
  }

  async function loadPreset(force) {
    if (!force && state.presetTags.length && Date.now() - state.presetTagsAt < LIST_TTL) {
      return state.presetTags;
    }
    try {
      var data = await api.endpoints.getTags();
      state.presetTags = Array.isArray(data.preset) ? data.preset : [];
      state.presetDeleted = Array.isArray(data.deleted) ? data.deleted : [];
      state.presetTagsAt = Date.now();
    } catch (e) {
      state.presetTags = state.presetTags || [];
      state.presetDeleted = state.presetDeleted || [];
    }
    return state.presetTags;
  }

  function presetTagNames() {
    return (state.presetTags || []).map(function (t) { return t.name; });
  }

  function isRead(date, kind) {
    return !!(state.readMap && state.readMap[readKey(date, kind)]);
  }

  function setRead(date, read, kind) {
    if (!state.readMap) state.readMap = {};
    read = !!read;
    state.readMap[readKey(date, kind)] = read;
    var list = kind === "weekly" ? state.weeklies : state.reports;
    (list || []).forEach(function (r) {
      if (r && r.date === date) r.read = read;
    });
    if (kind === "weekly" && state.weekly && state.weekly.date === date) state.weekly.read = read;
    if (kind !== "weekly" && state.report && state.report.date === date) state.report.read = read;
  }

  function readDotHTML(cls, date, kind) {
    if (!api.can("read-state")) return "";
    var read = isRead(date, kind);
    return '<span class="' + cls + (read ? " is-read" : "") + '" aria-hidden="true"></span>' +
      (read ? "" : '<span class="visually-hidden">未读</span>');
  }

  function readHint(read) {
    return read ? "当前已读，点击标为未读" : "当前未读，点击标为已读";
  }

  function readToggleHTML(date, kind) {
    if (!api.can("read-state")) return "";
    var read = isRead(date, kind);
    var hint = readHint(read);
    return (
      '<button class="read-toggle' + (read ? " is-read" : "") + '" id="btnRead" type="button" ' +
      'data-date="' + esc(date) + '" data-kind="' + esc(kind || "daily") + '" aria-pressed="' +
      (read ? "true" : "false") + '" title="' + esc(hint) + '" aria-label="' + esc(hint) + '">' +
      (read ? "已读" : "标为已读") + "</button>"
    );
  }

  function updateReadToggle(btn, date, kind) {
    if (!btn) return;
    var read = isRead(date, kind);
    var hint = readHint(read);
    btn.textContent = read ? "已读" : "标为已读";
    btn.classList.toggle("is-read", read);
    btn.setAttribute("aria-pressed", read ? "true" : "false");
    btn.title = hint;
    btn.setAttribute("aria-label", hint);
  }

  function refreshArchiveBody() {
    var body = $("#archiveBody");
    if (!body) return;
    if (state.route.view === "archive") body.innerHTML = reports.filteredListHTML("daily");
    else if (state.route.view === "weeklies") body.innerHTML = reports.filteredListHTML("weekly");
  }

  async function toggleRead(btn) {
    if (!btn || btn.disabled) return;
    var date = btn.dataset.date;
    var kind = btn.dataset.kind === "weekly" ? "weekly" : "daily";
    if (!DATE_RE.test(date || "")) return;
    var wasRead = isRead(date, kind);
    var nextRead = !wasRead;
    setRead(date, nextRead, kind);
    updateReadToggle(btn, date, kind);
    renderIssueList();
    refreshArchiveBody();
    btn.disabled = true;
    try {
      var data = await api.endpoints.setRead({ kind: kind, date: date, read: nextRead });
      var serverRead = data.read === true;
      setRead(date, serverRead, kind);
      if (serverRead) clearReadingPosition(kind, date);
      updateReadToggle(btn, date, kind);
      renderIssueList();
      refreshArchiveBody();
      toast(serverRead ? "已标为已读" : "已标为未读");
    } catch (err) {
      setRead(date, wasRead, kind);
      updateReadToggle(btn, date, kind);
      renderIssueList();
      refreshArchiveBody();
      toast((err && err.message) || "切换失败，已恢复原状态");
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------------------------------------ topbar context */
  function renderDateChip(reportDate) {
    if (!els.dateChip) return;
    if (!reportDate) {
      els.dateChip.hidden = true;
      els.dateChip.textContent = "";
      els.dateChip.removeAttribute("title");
      return;
    }
    var rel = relDayLabel(reportDate);
    els.dateChip.innerHTML =
      '<span class="date-text">' + esc(chipDate(reportDate)) + "</span>" +
      (rel ? '<span class="date-rel">' + rel + "</span>" : "");
    els.dateChip.title = cnDate(reportDate) + " 日报" + (rel ? " · " + rel : "");
    els.dateChip.hidden = false;
  }

  function setContext(text, reportDate) {
    renderDateChip(reportDate);
    els.context.textContent = text || "";
    els.context.title = text || "";
  }

  /* ------------------------------------------------------------ feedback */
  var CHIP_REASONS = [
    "与我的关注无关",
    "信息太旧 / 已看过",
    "内容太浅",
    "重复报道",
    "来源不可靠",
    "不关注这个方向"
  ];
  var REASON_MAX = 500;
  var SUGGESTION_MAX = 1000;
  var THUMB_DOWN_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M17 14V2"/>' +
    '<path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>' +
    "</svg>";
  var THUMB_UP_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M7 10v12"/>' +
    '<path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>' +
    "</svg>";
  var SHARE_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>' +
    '<path d="m8.59 13.51 6.83 3.98M15.41 6.51 8.59 10.49"/>' +
    "</svg>";
  var FAVORITE_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/>' +
    "</svg>";

  function syncFeedbackMap() {
    var map = {};
    var useful = {};
    (state.feedback || []).forEach(function (f) {
      if (!f || !f.itemId) return;
      if (f.type === "useful") useful[f.itemId] = f;
      else map[f.itemId] = f;
    });
    state.feedbackMap = map;
    state.usefulMap = useful;
  }
  function feedbackFor(itemId) {
    return (state.feedbackMap && state.feedbackMap[itemId]) || null;
  }
  function usefulFor(itemId) {
    return (state.usefulMap && state.usefulMap[itemId]) || null;
  }

  function syncFavoriteMap() {
    var map = {};
    (state.favorites || []).forEach(function (f) {
      if (f && f.itemId) map[f.itemId] = f;
    });
    state.favoriteMap = map;
  }
  function favoriteFor(itemId) {
    return (state.favoriteMap && state.favoriteMap[itemId]) || null;
  }

  function shareButtonHTML() {
    return (
      '<button class="feedback-btn share-btn" type="button" data-act="share" ' +
      'aria-label="复制这条的分享链接" title="复制这条的分享链接，别人打开会直达本条">' +
      SHARE_SVG + "</button>"
    );
  }

  function favoriteButtonHTML(itemId) {
    if (!api.can("favorites")) return "";
    var fav = !!favoriteFor(itemId);
    var hint = fav ? "已收藏，点击取消收藏" : "收藏这条，之后可在「收藏」页查看";
    return (
      '<button class="feedback-btn favorite' + (fav ? " done" : "") + '" type="button" data-act="favorite" ' +
      'aria-pressed="' + (fav ? "true" : "false") + '" aria-label="' + esc(hint) + '" title="' + esc(hint) + '">' +
      FAVORITE_SVG + "</button>"
    );
  }

  function feedbackActionHTML(itemId, title, section) {
    if (!itemId) return "";
    var share = shareButtonHTML();
    var rowAttrs =
      ' data-item-id="' + esc(itemId) + '" data-item-title="' + esc(title || "") +
      '" data-section="' + esc(section || "") + '"';
    if (!api.can("item-feedback")) {
      // 只读站点不显示反馈入口，但分享是阅读行为，仍然保留。
      return '<div class="item-actions"' + rowAttrs + ">" + share + "</div>";
    }
    var f = feedbackFor(itemId);
    var u = usefulFor(itemId);
    var label = f ? "已标记不感兴趣，点击修改原因或撤销" : "不感兴趣";
    var tip = f
      ? "不感兴趣 · 已反馈" + (f.reason ? "：" + f.reason : "") + "（点击修改原因或撤销）"
      : "不感兴趣：写下原因，会用于调整后续选题";
    return (
      '<div class="item-actions"' + rowAttrs + ">" +
      '<button class="feedback-btn useful' + (u ? " done" : "") + '" type="button" data-act="useful" ' +
      'aria-pressed="' + (u ? "true" : "false") + '" aria-label="这条有用" title="' +
      esc(u ? "已标记有用，再点一次取消" : "这条有用：会作为正向偏好，让后续多写类似内容") + '">' +
      THUMB_UP_SVG + "</button>" +
      '<button class="feedback-btn' + (f ? " done" : "") + '" type="button" data-act="feedback" ' +
      'aria-expanded="false" aria-label="' + esc(label) + '" title="' + esc(tip) + '">' +
      THUMB_DOWN_SVG + "</button>" +
      favoriteButtonHTML(itemId) +
      share +
      "</div>"
    );
  }

  function feedbackFormHTML(reason, canUndo) {
    var text = reason || "";
    return (
      '<div class="feedback-form">' +
      '<p class="feedback-form-title">为什么对这条不感兴趣？<span class="feedback-required">原因必填</span></p>' +
      '<div class="feedback-chips">' +
      CHIP_REASONS.map(function (r) {
        return '<button class="feedback-chip" type="button">' + esc(r) + "</button>";
      }).join("") +
      "</div>" +
      '<textarea class="feedback-textarea" maxlength="' + REASON_MAX + '" rows="3" ' +
      'placeholder="写下原因，会用于调整以后的选题和写法（必填）">' + esc(text) + "</textarea>" +
      '<div class="feedback-form-foot">' +
      '<span class="feedback-error" role="alert"></span>' +
      '<span class="feedback-count">' + text.length + "/" + REASON_MAX + "</span>" +
      (canUndo
        ? '<button class="feedback-delete" type="button" data-confirm="0" ' +
          'title="删除这条不感兴趣反馈，之后不会再用它调整选题">撤销反馈</button>'
        : "") +
      '<button class="btn feedback-cancel" type="button">取消</button>' +
      '<button class="btn primary feedback-submit" type="button">提交</button>' +
      "</div>" +
      "</div>"
    );
  }

  function currentDoc() {
    return state.route.view === "weekly" ? state.weekly : state.report;
  }
  function currentKind() {
    return state.route.view === "weekly" ? "weekly" : "daily";
  }

  function suggestionBoxHTML(kind) {
    if (!api.can("suggestions")) return "";
    var weekly = kind === "weekly";
    var label = weekly ? "周报" : "日报";
    var placeholder = weekly
      ? "例如：多关注开源模型；少写并购传闻；判断部分再具体些……"
      : "例如：多关注 AI 医疗；少写估值传闻；国外部分按公司归类……";
    return (
      '<section class="feedback-box" id="suggestionBox">' +
      "<h2>这期" + label + "怎么样？</h2>" +
      "<p>写下你的建议：想看什么方向、哪条写得不好、希望增加或减少什么。建议会用于优化后续" + label + "。</p>" +
      '<textarea id="suggestionInput" class="feedback-textarea" maxlength="' + SUGGESTION_MAX + '" rows="4" ' +
      'placeholder="' + esc(placeholder) + '"></textarea>' +
      '<div class="feedback-form-foot">' +
      '<span class="feedback-error" id="suggestionError" role="alert"></span>' +
      '<span class="feedback-count" id="suggestionCount">0/' + SUGGESTION_MAX + "</span>" +
      '<button class="btn primary" id="suggestionSubmit" type="button">提交建议</button>' +
      "</div>" +
      '<p class="feedback-thanks" id="suggestionThanks" hidden>已收到建议，感谢！会用于优化后续' + label + "。</p>" +
      "</section>"
    );
  }

  function formError(form, msg) {
    var el = form.querySelector(".feedback-error");
    if (el) el.textContent = msg || "";
  }

  function openFeedbackForm(row) {
    var next = row.nextElementSibling;
    if (next && next.classList.contains("feedback-form")) {
      var ta = next.querySelector("textarea");
      if (ta) ta.focus();
      return;
    }
    var existing = feedbackFor(row.dataset.itemId);
    var wrap = document.createElement("div");
    wrap.innerHTML = feedbackFormHTML(existing ? existing.reason : "", !!existing);
    var form = wrap.firstElementChild;
    row.insertAdjacentElement("afterend", form);
    row.querySelector(".feedback-btn").setAttribute("aria-expanded", "true");
    var textarea = form.querySelector("textarea");
    if (textarea) {
      textarea.focus();
      try { textarea.setSelectionRange(textarea.value.length, textarea.value.length); } catch (e) { /* ignore */ }
    }
  }

  function closeFeedbackForm(row) {
    var next = row.nextElementSibling;
    if (next && next.classList.contains("feedback-form")) next.remove();
    var btn = row.querySelector(".feedback-btn");
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function pushFeedbackRecord(rec) {
    state.feedback = (state.feedback || []).filter(function (f) {
      return !(f && f.itemId === rec.itemId && f.type === rec.type);
    });
    state.feedback.push(rec);
    syncFeedbackMap();
  }

  async function submitItemFeedback(form, row) {
    var textarea = form.querySelector("textarea");
    var reason = (textarea.value || "").trim();
    if (!reason) {
      formError(form, "请填写原因，原因不能为空");
      textarea.focus();
      return;
    }
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      formError(form, "页面状态已变化，请刷新后重试");
      return;
    }
    var btn = form.querySelector(".feedback-submit");
    btn.disabled = true;
    btn.textContent = "提交中…";
    try {
      var data = await api.endpoints.addFeedback({
        type: "not_interested",
        kind: kind,
        date: doc.date,
        itemId: row.dataset.itemId,
        reason: reason
      }, "提交失败");
      pushFeedbackRecord(data.feedback);
      var itemId = row.dataset.itemId;
      var title = row.dataset.itemTitle;
      var section = row.dataset.section;
      form.remove();
      row.outerHTML = feedbackActionHTML(itemId, title, section);
      toast(kind === "weekly" ? "已记录，会用于优化后续周报；点「撤销」可撤回" : "已记录，会用于优化后续日报；点「撤销」可撤回");
    } catch (err) {
      formError(form, (err && err.message) || "提交失败，请稍后重试");
      btn.disabled = false;
      btn.textContent = "提交";
    }
  }

  // 二次确认按钮：点一次进入确认态，4 秒没有再次点击自动恢复；反馈表单与反馈汇总共用。
  function makeConfirmButton(options) {
    var timer = 0;
    function disarm(btn) {
      if (!btn) return;
      clearTimeout(timer);
      btn.dataset.confirm = "0";
      btn.classList.remove("confirming");
      btn.textContent = options.idleText;
      btn.title = options.idleTitle;
      btn.disabled = false;
    }
    function arm(btn) {
      if (!btn) return;
      btn.dataset.confirm = "1";
      btn.classList.add("confirming");
      btn.textContent = options.armText;
      btn.title = options.armTitle;
      clearTimeout(timer);
      timer = setTimeout(function () { disarm(btn); }, 4000);
    }
    function clear() { clearTimeout(timer); }
    return { arm: arm, disarm: disarm, clear: clear };
  }

  var feedbackFormConfirm = makeConfirmButton({
    armText: "确认撤销？",
    armTitle: "再点一次即删除这条反馈；4 秒内没有再次点击会自动取消",
    idleText: "撤销反馈",
    idleTitle: "删除这条不感兴趣反馈，之后不会再用它调整选题"
  });

  var feedbackPageConfirm = makeConfirmButton({
    armText: "确认删除？",
    armTitle: "再点一次即删除这条反馈；4 秒内没有再次点击会自动取消",
    idleText: "删除",
    idleTitle: "删除这条反馈，删除后不再用于调整后续内容"
  });

  async function undoFeedback(row, btn, form) {
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      toast("页面状态已变化，请刷新后重试");
      feedbackFormConfirm.disarm(btn);
      return;
    }
    var itemId = row.dataset.itemId;
    var title = row.dataset.itemTitle;
    var section = row.dataset.section;
    btn.disabled = true;
    btn.textContent = "撤销中…";
    try {
      await api.endpoints.deleteFeedback(
        { kind: kind, date: doc.date, itemId: itemId }, "撤销失败"
      );
      state.feedback = (state.feedback || []).filter(function (f) {
        return !(f && f.itemId === itemId && f.type === "not_interested");
      });
      syncFeedbackMap();
      feedbackFormConfirm.clear();
      if (form) form.remove();
      row.outerHTML = feedbackActionHTML(itemId, title, section);
      toast("已撤销，这条不再作为不感兴趣反馈");
    } catch (err) {
      feedbackFormConfirm.disarm(btn);
      toast((err && err.message) || "撤销失败，请稍后重试");
    }
  }

  async function submitSuggestion() {
    var input = $("#suggestionInput");
    if (!input) return;
    var reason = (input.value || "").trim();
    var errEl = $("#suggestionError");
    if (!reason) {
      if (errEl) errEl.textContent = "请先写下建议，内容不能为空";
      input.focus();
      return;
    }
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      if (errEl) errEl.textContent = "页面状态已变化，请刷新后重试";
      return;
    }
    var btn = $("#suggestionSubmit");
    btn.disabled = true;
    btn.textContent = "提交中…";
    try {
      await api.endpoints.addFeedback(
        { type: "suggestion", kind: kind, date: doc.date, reason: reason }, "提交失败"
      );
      input.value = "";
      if (errEl) errEl.textContent = "";
      var counter = $("#suggestionCount");
      if (counter) counter.textContent = "0/" + SUGGESTION_MAX;
      var thanks = $("#suggestionThanks");
      if (thanks) thanks.hidden = false;
      toast("建议已提交，感谢反馈");
    } catch (err) {
      if (errEl) errEl.textContent = (err && err.message) || "提交失败，请稍后重试";
    } finally {
      btn.disabled = false;
      btn.textContent = "提交建议";
    }
  }

  async function toggleUseful(row, btn) {
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      toast("页面状态已变化，请刷新后重试");
      return;
    }
    var itemId = row.getAttribute("data-item-id");
    if (!itemId) return;
    var has = !!usefulFor(itemId);
    btn.disabled = true;
    try {
      var payload = {
        type: "useful",
        kind: kind,
        date: doc.date,
        itemId: itemId
      };
      var data = has
        ? await api.endpoints.deleteFeedback(payload, "操作失败")
        : await api.endpoints.addFeedback(payload, "操作失败");
      if (has) {
        state.feedback = (state.feedback || []).filter(function (f) {
          return !(f && f.type === "useful" && f.itemId === itemId);
        });
        toast("已取消「有用」标记");
      } else {
        state.feedback = (state.feedback || []).concat([data.feedback]);
        toast(kind === "weekly" ? "已记录，会用于优化后续周报" : "已记录，会用于优化后续日报");
      }
      syncFeedbackMap();
      var u = usefulFor(itemId);
      btn.classList.toggle("done", !!u);
      btn.setAttribute("aria-pressed", u ? "true" : "false");
      btn.title = u ? "已标记有用，再点一次取消" : "这条有用：会作为正向偏好，让后续多写类似内容";
    } catch (err) {
      toast((err && err.message) || "操作失败，请稍后重试");
    } finally {
      btn.disabled = false;
    }
  }

  async function toggleFavorite(row, btn) {
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      toast("页面状态已变化，请刷新后重试");
      return;
    }
    var itemId = row.getAttribute("data-item-id");
    if (!itemId) return;
    var next = !favoriteFor(itemId);
    btn.disabled = true;
    try {
      var data = await api.endpoints.setFavorite({
        kind: kind,
        date: doc.date,
        itemId: itemId,
        favorite: next
      }, "操作失败");
      state.favorites = (state.favorites || []).filter(function (f) {
        return !(f && f.itemId === itemId);
      });
      if (data.favorite && data.record) state.favorites.push(data.record);
      syncFavoriteMap();
      doc.favorites = (state.favorites || []).slice();
      var fav = !!favoriteFor(itemId);
      btn.classList.toggle("done", fav);
      btn.setAttribute("aria-pressed", fav ? "true" : "false");
      var hint = fav ? "已收藏，点击取消收藏" : "收藏这条，之后可在「收藏」页查看";
      btn.title = hint;
      btn.setAttribute("aria-label", hint);
      toast(fav ? "已收藏" : "已取消收藏");
    } catch (err) {
      toast((err && err.message) || "操作失败，请稍后重试");
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------------------------------------ widgets */
  // 每个交互区域一个 widget module：只暴露窄接口（handleClick/handleInput/handleKeydown），
  // 由下方统一的委托监听按注册顺序分派；模块内部只关心自己的 DOM 约定与 data-* 属性。
  var tagFilterWidget = {
    open: openTagFilterSheet,
    close: closeTagFilterSheet,
    handleClick: function (e) {
      if (e.target.closest("[data-tf-open]")) { tagFilterWidget.open(); return true; }
      if (e.target.closest("[data-tf-close]")) { tagFilterWidget.close(); return true; }
      var mode = e.target.closest("[data-tf-mode]");
      if (mode) {
        var row = mode.closest("[data-tag]");
        if (row) setTagFilterMode(row.getAttribute("data-tag"), mode.getAttribute("data-tf-mode"));
        return true;
      }
      if (e.target.closest("[data-tf-clear]")) { clearTagFilter(); return true; }
      return false;
    }
  };

  var feedbackPageWidget = {
    handleClick: function (e) {
      var typeBtn = e.target.closest("[data-fb-type]");
      if (typeBtn) {
        state.feedbackType = typeBtn.dataset.fbType || "all";
        paintFeedbackList();
        return true;
      }
      var kindBtn = e.target.closest("[data-fb-kind]");
      if (kindBtn) {
        state.feedbackKind = kindBtn.dataset.fbKind || "all";
        paintFeedbackList();
        return true;
      }
      var jump = e.target.closest(".fb-jump");
      if (jump) { openFeedbackSource(jump); return true; }
      var del = e.target.closest(".fb-del");
      if (del) { handleFbDelete(del); return true; }
      return false;
    }
  };

  var tagEditorWidget = {
    handleClick: function (e) {
      var tagEdit = e.target.closest(".tag-edit");
      if (tagEdit) {
        if (api.can("tag-edit")) {
          var row = tagEdit.closest(".item-tags");
          if (row) toggleTagEditor(row);
        }
        return true;
      }
      var displayChip = e.target.closest(".item-tags .tag-chip");
      if (displayChip) {
        if (api.can("tag-edit")) {
          var chipRow = displayChip.closest(".item-tags");
          if (chipRow) toggleTagEditor(chipRow);
        }
        return true;
      }
      var tagForm = e.target.closest(".tag-form");
      if (!tagForm) return false;
      var removeChip = e.target.closest(".tag-chip.removable");
      if (removeChip) {
        removeChip.remove();
        ensureTagEmpty(tagForm);
        renderTagSuggestions(tagForm);
        return true;
      }
      var suggestRemove = e.target.closest(".tag-suggest-remove");
      if (suggestRemove) { removePresetFromEditor(suggestRemove.dataset.tag, tagForm); return true; }
      var suggest = e.target.closest(".tag-suggest");
      if (suggest) { addTagToEditor(tagForm, suggest.dataset.tag); return true; }
      if (e.target.closest(".tag-add")) {
        var tagInput = tagForm.querySelector(".tag-input");
        if (tagInput && addTagToEditor(tagForm, tagInput.value)) tagInput.value = "";
        return true;
      }
      if (e.target.closest(".tag-cancel")) { closeTagEditor(tagForm); return true; }
      if (e.target.closest(".tag-save")) { saveItemTags(tagForm); return true; }
      return true; // 原实现中 tag-form 内未匹配的点击不会再落入后续条目操作
    },
    handleKeydown: function (e) {
      var input = e.target.closest ? e.target.closest(".tag-input") : null;
      var form = input && input.closest(".tag-form");
      if (form && (e.key === "Enter" || e.key === "Return")) {
        e.preventDefault();
        if (addTagToEditor(form, input.value)) {
          input.value = "";
          input.focus();
        }
        return true;
      }
      if (e.key === "Escape") {
        var openTagForm = e.target.closest ? e.target.closest(".tag-form") : null;
        if (openTagForm) {
          e.preventDefault();
          closeTagEditor(openTagForm);
          return true;
        }
      }
      return false;
    }
  };

  var tagManagerWidget = {
    handleClick: function (e) {
      if (e.target.closest("#tagAddBtn")) { addPresetFromPage(); return true; }
      var colorOpen = e.target.closest(".tag-color-open");
      if (colorOpen) { toggleTagColorPicker(colorOpen.dataset.tag); return true; }
      var colorSwatch = e.target.closest(".tag-color-swatch") || e.target.closest(".tag-color-reset");
      if (colorSwatch) {
        saveTagColor(colorSwatch.dataset.tag, colorSwatch.dataset.color || "");
        return true;
      }
      var rename = e.target.closest(".tag-rename");
      if (rename) { startRenameTag(rename.dataset.tag); return true; }
      if (e.target.closest(".tag-rename-save")) { saveTagRename(); return true; }
      if (e.target.closest(".tag-rename-cancel")) { cancelRenameTag(); return true; }
      var del = e.target.closest(".tag-del");
      if (del) { deletePresetTag(del.dataset.tag); return true; }
      var restore = e.target.closest(".tag-restore");
      if (restore) { restorePresetTag(restore.dataset.tag); return true; }
      return false;
    },
    handleKeydown: function (e) {
      var renameInput = e.target.closest ? e.target.closest(".tag-rename-input") : null;
      if (renameInput && (e.key === "Enter" || e.key === "Return")) {
        e.preventDefault();
        saveTagRename();
        return true;
      }
      if (renameInput && e.key === "Escape") {
        e.preventDefault();
        cancelRenameTag();
        return true;
      }
      var addInput = e.target.closest ? e.target.closest("#tagAddInput") : null;
      if (addInput && (e.key === "Enter" || e.key === "Return")) {
        e.preventDefault();
        addPresetFromPage();
        return true;
      }
      return false;
    }
  };

  var readWidget = {
    handleClick: function (e) {
      var btn = e.target.closest(".read-toggle");
      if (btn) { toggleRead(btn); return true; }
      return false;
    }
  };

  var shareWidget = {
    handleClick: function (e) {
      var shareBtn = e.target.closest(".share-btn");
      if (shareBtn) {
        shareItem(shareBtn.closest(".item-actions"));
        return true;
      }
      if (e.target.closest("#btnShare")) { shareCurrent(); return true; }
      return false;
    }
  };

  var favoriteWidget = {
    handleClick: function (e) {
      var favRemoveBtn = e.target.closest("[data-fav-remove]");
      if (favRemoveBtn) { removeFavorite(favRemoveBtn); return true; }
      var favBtn = e.target.closest('.feedback-btn[data-act="favorite"]');
      if (favBtn) {
        var row = favBtn.closest(".item-actions");
        if (row) toggleFavorite(row, favBtn);
        return true;
      }
      return false;
    }
  };

  var itemActionsWidget = {
    handleClick: function (e) {
      var feedbackBtn = e.target.closest(".feedback-btn");
      if (feedbackBtn) {
        var row = feedbackBtn.closest(".item-actions");
        if (!row) return true;
        var act = feedbackBtn.getAttribute("data-act");
        if (act === "useful") { toggleUseful(row, feedbackBtn); return true; }
        var next = row.nextElementSibling;
        if (next && next.classList.contains("feedback-form")) closeFeedbackForm(row);
        else openFeedbackForm(row);
        return true;
      }
      var deleteBtn = e.target.closest(".feedback-delete");
      if (deleteBtn) {
        if (deleteBtn.dataset.confirm === "1") {
          var deleteForm = deleteBtn.closest(".feedback-form");
          var deleteRow = deleteForm && deleteForm.previousElementSibling;
          if (deleteForm && deleteRow) undoFeedback(deleteRow, deleteBtn, deleteForm);
        } else {
          feedbackFormConfirm.arm(deleteBtn);
        }
        return true;
      }
      var chip = e.target.closest(".feedback-chip");
      if (chip) {
        var form = chip.closest(".feedback-form");
        var textarea = form && form.querySelector("textarea");
        if (!textarea) return true;
        var text = chip.textContent.trim();
        var cur = textarea.value.trim();
        var picked = cur.split(/[；;]/).map(function (s) { return s.trim(); });
        if (picked.indexOf(text) < 0) {
          textarea.value = cur ? cur.replace(/[；;]\s*$/, "") + "；" + text : text;
        }
        textarea.focus();
        try { textarea.setSelectionRange(textarea.value.length, textarea.value.length); } catch (err) { /* ignore */ }
        formError(form, "");
        var counter = form.querySelector(".feedback-count");
        if (counter) counter.textContent = textarea.value.length + "/" + REASON_MAX;
        return true;
      }
      var cancel = e.target.closest(".feedback-cancel");
      if (cancel) {
        var wrap = cancel.closest(".feedback-form");
        var owner = wrap && wrap.previousElementSibling;
        if (owner && owner.classList.contains("item-actions")) closeFeedbackForm(owner);
        else if (wrap) wrap.remove();
        return true;
      }
      var submitBtn = e.target.closest(".feedback-submit");
      if (submitBtn) {
        var formEl = submitBtn.closest(".feedback-form");
        var ownerRow = formEl && formEl.previousElementSibling;
        if (formEl && ownerRow) submitItemFeedback(formEl, ownerRow);
        return true;
      }
      if (e.target.closest("#suggestionSubmit")) { submitSuggestion(); return true; }
      return false;
    },
    handleInput: function (e) {
      var textarea = e.target.closest ? e.target.closest(".feedback-textarea") : null;
      if (!textarea) return false;
      var form = textarea.closest(".feedback-form") || textarea.closest(".feedback-box");
      if (!form) return true;
      var counter = form.querySelector(".feedback-count");
      var max = Number(textarea.getAttribute("maxlength")) ||
        (form.id === "suggestionBox" ? SUGGESTION_MAX : REASON_MAX);
      if (counter) counter.textContent = textarea.value.length + "/" + max;
      if (form.classList.contains("feedback-form")) formError(form, "");
      else if (form.id === "suggestionBox") {
        var errEl = $("#suggestionError");
        if (errEl) errEl.textContent = "";
      }
      return true;
    },
    handleKeydown: function (e) {
      var textarea = e.target.closest ? e.target.closest(".feedback-textarea") : null;
      if (!textarea) return false;
      if (e.key === "Escape") {
        var form = textarea.closest(".feedback-form");
        if (form) {
          e.preventDefault();
          var row = form.previousElementSibling;
          if (row && row.classList.contains("item-actions")) closeFeedbackForm(row);
        }
        return true;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || e.key === "Return")) {
        e.preventDefault();
        var feedbackForm = textarea.closest(".feedback-form");
        if (feedbackForm) {
          var owner = feedbackForm.previousElementSibling;
          if (owner) submitItemFeedback(feedbackForm, owner);
        } else {
          submitSuggestion();
        }
        return true;
      }
      return true;
    }
  };

  var archivePageWidget = {
    handleInput: function (e) {
      var input = e.target.closest ? e.target.closest("#archiveFilter") : null;
      if (!input) return false;
      state.archiveFilter = input.value;
      var body = $("#archiveBody");
      if (body) {
        var kind = state.route.view === "weeklies" ? "weekly" : "daily";
        body.innerHTML = reports.filteredListHTML(kind);
      }
      return true;
    }
  };

  var errorStateWidget = {
    handleClick: function (e) {
      if (e.target.closest("#btnRetry")) { route(); return true; }
      return false;
    }
  };

  var clickWidgets = [
    tagFilterWidget, feedbackPageWidget, tagEditorWidget, tagManagerWidget,
    readWidget, shareWidget, favoriteWidget, itemActionsWidget, errorStateWidget
  ];
  var inputWidgets = [archivePageWidget, itemActionsWidget];
  var keydownWidgets = [tagManagerWidget, tagEditorWidget, itemActionsWidget];

  // 唯一的主区域委托监听：按注册顺序交给各 widget module，第一个命中并返回 true 的生效。
  function dispatchWidget(modules, method, e) {
    if (!e.target || !e.target.closest) return;
    for (var i = 0; i < modules.length; i += 1) {
      var handler = modules[i][method];
      if (typeof handler === "function" && handler(e) === true) return;
    }
  }
  function onMainClick(e) { dispatchWidget(clickWidgets, "handleClick", e); }
  function onMainInput(e) { dispatchWidget(inputWidgets, "handleInput", e); }
  function onMainKeydown(e) { dispatchWidget(keydownWidgets, "handleKeydown", e); }

  /* ------------------------------------------------------------ tags */
  function findItemById(itemId) {
    var doc = currentDoc();
    if (!doc || !itemId) return null;
    var found = null;
    (doc.sections || []).forEach(function (s) {
      (s.items || []).forEach(function (it) {
        if (it.id === itemId) found = it;
      });
    });
    return found;
  }

  function normalizeTag(raw) {
    var s = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
    if (!s || s.length > 5) return "";
    if (/[、,，;；/|<>]/.test(s)) return "";
    return s;
  }

  var TAG_PLUS_SVG =
    '<svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">' +
    '<path d="M10 4v12M4 10h12"/></svg>';

  // 与 server.py 的 TAG_COLORS 一一对应；全部为淡色底，深浅主题各有一套配色。
  var TAG_COLORS = [
    { id: "red", label: "珊瑚" },
    { id: "orange", label: "杏橙" },
    { id: "amber", label: "米黄" },
    { id: "green", label: "薄荷" },
    { id: "teal", label: "青绿" },
    { id: "blue", label: "天蓝" },
    { id: "indigo", label: "靛蓝" },
    { id: "purple", label: "淡紫" },
    { id: "pink", label: "樱粉" },
    { id: "gray", label: "灰蓝" }
  ];
  var TAG_COLOR_IDS = TAG_COLORS.map(function (c) { return c.id; });

  function tagColorOf(name) {
    var list = state.presetTags || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].name === name) {
        var c = list[i].color;
        return TAG_COLOR_IDS.indexOf(c) >= 0 ? c : "";
      }
    }
    return "";
  }

  function itemTagColor(name, item) {
    var c = item && item.tagColors ? item.tagColors[name] : "";
    if (!c) c = tagColorOf(name);
    return TAG_COLOR_IDS.indexOf(c) >= 0 ? c : "";
  }

  function tintClass(color) {
    return color ? " tag-tint-" + color : "";
  }

  function itemTagsHTML(item) {
    if (!item || !item.id) return "";
    var tags = item.tags || [];
    var chips = tags.map(function (t) {
      return '<span class="tag-chip' + tintClass(itemTagColor(t, item)) + '" data-tag="' +
        esc(t) + '">' + esc(t) + "</span>";
    }).join("");
    if (!api.can("tag-edit")) {
      return chips ? '<div class="item-tags" data-item-id="' + esc(item.id) + '">' + chips + "</div>" : "";
    }
    return (
      '<div class="item-tags" data-item-id="' + esc(item.id) + '">' + chips +
      '<button class="tag-edit" type="button" data-act="tag-edit" aria-expanded="false" ' +
      'aria-label="' + (tags.length ? "编辑这条的标签" : "给这条加标签") + '" ' +
      'title="' + (tags.length ? "编辑这条的标签" : "加标签") + '">' +
      TAG_PLUS_SVG + "</button>" +
      "</div>"
    );
  }

  function editorTags(form) {
    return $$(".tag-selected .tag-chip[data-tag]", form).map(function (el) {
      return el.dataset.tag;
    });
  }

  function renderTagSuggestions(form) {
    var box = form.querySelector(".tag-suggestions");
    if (!box) return;
    var selected = editorTags(form);
    var names = presetTagNames().filter(function (n) { return selected.indexOf(n) < 0; });
    if (!names.length) {
      box.innerHTML = '<span class="tag-suggest-empty">没有更多预设标签，直接输入即可（保存后自动加入预设）。</span>';
      return;
    }
    box.innerHTML =
      '<span class="tag-suggest-label">预设标签</span>' +
      names.slice(0, 30).map(function (n) {
        return (
          '<span class="tag-suggest-wrap' + tintClass(tagColorOf(n)) + '">' +
          '<button class="tag-suggest" type="button" data-tag="' + esc(n) + '">' + esc(n) + "</button>" +
          '<button class="tag-suggest-remove" type="button" data-tag="' + esc(n) + '" ' +
          'aria-label="从待选标签移除 ' + esc(n) + '" title="从待选标签移除（不合适用于分类）">×</button>' +
          "</span>"
        );
      }).join("") +
      '<a class="tag-manage-link" href="#/tags">管理</a>';
  }

  async function removePresetFromEditor(name, form) {
    if (!window.confirm(
      "从待选标签移除「" + name + "」？\n" +
      "它不会再作为预设建议出现，整理任务也不会自动加回；已经加到条目上的标签不受影响。"
    )) return;
    try {
      var data = await api.endpoints.tagAction({ action: "delete", name: name }, "移除失败");
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      if (form && form.isConnected) renderTagSuggestions(form);
      toast("已从待选标签移除「" + name + "」");
    } catch (e) {
      toast((e && e.message) || "移除失败，请稍后重试");
    }
  }

  function tagEditorHTML(item) {
    var tags = item.tags || [];
    var selected = tags.map(function (t) {
      return '<button class="tag-chip removable' + tintClass(itemTagColor(t, item)) +
        '" type="button" data-tag="' + esc(t) + '">' +
        esc(t) + ' <span aria-hidden="true">×</span></button>';
    }).join("") || '<span class="tag-empty">还没有标签</span>';
    return (
      '<div class="tag-form" data-item-id="' + esc(item.id) + '">' +
      '<p class="tag-form-title">编辑标签<span class="tag-form-hint">优先选预设；每条 1–4 个，不必凑 2 个；建议 2 字，最多 5 字，不写 AI</span></p>' +
      '<div class="tag-selected">' + selected + "</div>" +
      '<div class="tag-input-row">' +
      '<input class="tag-input" type="text" maxlength="5" autocomplete="off" ' +
      'placeholder="输入标签后回车，或点下面的预设标签" aria-label="新标签" />' +
      '<button class="btn tag-add" type="button">添加</button>' +
      "</div>" +
      '<div class="tag-suggestions"></div>' +
      '<div class="feedback-form-foot">' +
      '<span class="feedback-error" role="alert"></span>' +
      '<button class="btn tag-cancel" type="button">取消</button>' +
      '<button class="btn primary tag-save" type="button">保存</button>' +
      "</div>" +
      "</div>"
    );
  }

  function toggleTagEditor(row) {
    var next = row.nextElementSibling;
    if (next && next.classList.contains("tag-form")) {
      closeTagEditor(next);
      return;
    }
    var item = findItemById(row.dataset.itemId);
    if (!item) return;
    var wrap = document.createElement("div");
    wrap.innerHTML = tagEditorHTML(item);
    var form = wrap.firstElementChild;
    row.insertAdjacentElement("afterend", form);
    var editBtn = row.querySelector(".tag-edit");
    if (editBtn) editBtn.setAttribute("aria-expanded", "true");
    // 不自动聚焦输入框：手机上会立刻弹出键盘，挡住标签建议与页面。
    loadPreset().then(function () {
      if (form.isConnected) renderTagSuggestions(form);
    });
  }

  function closeTagEditor(form) {
    var row = form.previousElementSibling;
    if (row && row.classList.contains("item-tags")) {
      var btn = row.querySelector(".tag-edit");
      if (btn) btn.setAttribute("aria-expanded", "false");
    }
    form.remove();
  }

  function ensureTagEmpty(form) {
    var box = form.querySelector(".tag-selected");
    if (box && !box.querySelector(".tag-chip")) {
      box.innerHTML = '<span class="tag-empty">还没有标签</span>';
    }
  }

  function addTagToEditor(form, raw) {
    var input = form.querySelector(".tag-input");
    var err = form.querySelector(".feedback-error");
    var name = normalizeTag(raw);
    if (!name) {
      if (err) err.textContent = "标签 1–5 个字（尽量 2 字），不写 AI，且不能含、,;／/|<>";
      return false;
    }
    var selected = editorTags(form);
    if (selected.indexOf(name) >= 0) {
      if (input) input.value = "";
      return true;
    }
    if (selected.length >= 4) {
      if (err) err.textContent = "每条最多 4 个标签";
      return false;
    }
    var box = form.querySelector(".tag-selected");
    var empty = box && box.querySelector(".tag-empty");
    if (empty) empty.remove();
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tag-chip removable" + tintClass(tagColorOf(name));
    chip.dataset.tag = name;
    chip.innerHTML = esc(name) + ' <span aria-hidden="true">×</span>';
    if (box) box.appendChild(chip);
    if (err) err.textContent = "";
    renderTagSuggestions(form);
    return true;
  }

  async function saveItemTags(form) {
    var row = form.previousElementSibling;
    if (!row || !row.classList.contains("item-tags")) return;
    var doc = currentDoc();
    var kind = currentKind();
    if (!doc || !doc.date) {
      formError(form, "页面状态已变化，请刷新后重试");
      return;
    }
    var btn = form.querySelector(".tag-save");
    btn.disabled = true;
    btn.textContent = "保存中…";
    try {
      var data = await api.endpoints.saveItemTags({
        kind: kind,
        date: doc.date,
        itemId: row.dataset.itemId,
        tags: editorTags(form)
      }, "保存失败");
      if (Array.isArray(data.preset)) {
        state.presetTags = data.preset;
        state.presetTagsAt = Date.now();
      }
      var item = findItemById(row.dataset.itemId);
      if (item) {
        item.tags = data.tags || [];
        item.tagsCustom = !!item.tags.length;
        item.tagColors = {};
        item.tags.forEach(function (t) {
          var c = tagColorOf(t);
          if (c) item.tagColors[t] = c;
        });
      }
      var item2 = item || { id: row.dataset.itemId, tags: data.tags || [], tagColors: {} };
      if (!item2.tagColors) {
        item2.tagColors = {};
        (item2.tags || []).forEach(function (t) {
          var c = tagColorOf(t);
          if (c) item2.tagColors[t] = c;
        });
      }
      form.remove();
      row.outerHTML = itemTagsHTML(item2);
      toast("标签已保存");
    } catch (err) {
      formError(form, (err && err.message) || "保存失败，请稍后重试");
      btn.disabled = false;
      btn.textContent = "保存";
    }
  }

  function sourceLabel(src) {
    return src === "user" ? "用户添加" : "整理者添加";
  }

  function tagColorPickerHTML(name, color) {
    var current = TAG_COLOR_IDS.indexOf(color) >= 0 ? color : "";
    var swatches = TAG_COLORS.map(function (c) {
      var active = current === c.id;
      return (
        '<button class="tag-color-swatch tag-tint-' + c.id + (active ? " is-active" : "") + '" ' +
        'type="button" data-tag="' + esc(name) + '" data-color="' + c.id + '" ' +
        'title="' + c.label + '" aria-label="' + c.label + '" aria-pressed="' +
        (active ? "true" : "false") + '"></button>'
      );
    }).join("");
    return (
      '<li class="tag-color-row">' +
      '<div class="tag-color-picker" role="group" aria-label="「' + esc(name) + '」的颜色">' +
      '<span class="tag-color-picker-label">淡色底</span>' +
      swatches +
      '<button class="tag-color-reset' + (current ? "" : " is-active") + '" type="button" data-tag="' +
      esc(name) + '" data-color="" aria-pressed="' + (current ? "false" : "true") + '">默认</button>' +
      "</div></li>"
    );
  }

  function tagsPageHTML() {
    var preset = state.presetTags || [];
    var deleted = state.presetDeleted || [];
    var rows = preset.map(function (t) {
      if (state.renamingTag === t.name) {
        return (
          '<li class="tag-manage-row renaming">' +
          '<input id="tagRenameInput" class="tag-input tag-rename-input" type="text" maxlength="5" ' +
          'value="' + esc(t.name) + '" data-old="' + esc(t.name) + '" aria-label="新的标签名" />' +
          '<button class="tag-rename-save" type="button">保存</button>' +
          '<button class="tag-rename-cancel" type="button">取消</button>' +
          "</li>"
        );
      }
      var color = TAG_COLOR_IDS.indexOf(t.color) >= 0 ? t.color : "";
      var isOpen = state.tagColorOpen === t.name;
      var row =
        '<li class="tag-manage-row">' +
        '<span class="tag-manage-name"><span class="tag-chip tag-manage-chip' +
        tintClass(color) + '">' + esc(t.name) + "</span></span>" +
        '<span class="tag-manage-meta">' + sourceLabel(t.source) + " · 使用 " + (t.usage || 0) + " 条</span>" +
        '<span class="tag-manage-actions">' +
        '<button class="tag-color-open' + (isOpen ? " is-open" : "") + '" type="button" data-tag="' +
        esc(t.name) + '" title="给这个标签选一个淡色底" aria-expanded="' +
        (isOpen ? "true" : "false") + '">颜色</button>' +
        '<button class="tag-rename" type="button" data-tag="' + esc(t.name) + '" ' +
        'title="直接修改这个标签名">改名</button>' +
        '<button class="tag-del" type="button" data-tag="' + esc(t.name) + '" ' +
        'title="从预设列表删除，之后整理任务不会自动加回">删除</button>' +
        "</span></li>";
      if (isOpen) row += tagColorPickerHTML(t.name, color);
      return row;
    }).join("");
    var deletedRows = deleted.map(function (t) {
      var color = TAG_COLOR_IDS.indexOf(t.color) >= 0 ? t.color : "";
      return (
        '<li class="tag-manage-row">' +
        '<span class="tag-manage-name"><span class="tag-chip tag-manage-chip' +
        tintClass(color) + '">' + esc(t.name) + "</span></span>" +
        '<span class="tag-manage-meta">已删除</span>' +
        '<span class="tag-manage-actions">' +
        '<button class="tag-restore" type="button" data-tag="' + esc(t.name) + '" ' +
        'title="恢复到预设列表">恢复</button>' +
        "</span></li>"
      );
    }).join("");
    return (
      '<div class="page tag-page">' +
      "<h1>标签管理</h1>" +
      '<p class="page-sub">整理报告时优先从预设标签里选。标签尽量 2 个字（少量 3–5 个字），' +
      "不要写「AI」（本报告本身就是 AI 主题）。点标签旁的「改名」可直接修改标签名；" +
      "点「颜色」可给一部分标签选一个淡色底（只影响页面显示，不改 Markdown、不影响统计与同步）；" +
      "整理者新用到的标签、以及你在条目上新增的标签，都会自动加入预设；" +
      "手动删除的标签不会再被自动加回，可随时恢复。</p>" +
      '<section class="tag-manage">' +
      '<h2>预设待选标签 <span class="tag-manage-count">' + preset.length + "</span></h2>" +
      '<div class="tag-add-row">' +
      '<input id="tagAddInput" class="tag-input" type="text" maxlength="5" autocomplete="off" ' +
      'placeholder="输入新标签，回车添加" aria-label="新标签" />' +
      '<button class="btn primary" id="tagAddBtn" type="button">添加</button>' +
      "</div>" +
      '<p class="tag-manage-error" id="tagManageError" role="alert"></p>' +
      (preset.length
        ? '<ul class="tag-manage-list">' + rows + "</ul>"
        : '<p class="page-empty">还没有预设标签：整理报告写入标签或在这里手动添加。</p>') +
      "</section>" +
      '<section class="tag-manage">' +
      '<h2>用户删除的标签 <span class="tag-manage-count">' + deleted.length + "</span></h2>" +
      '<p class="tag-manage-note">这些标签不会被执行同步的整理任务自动加回。</p>' +
      (deleted.length
        ? '<ul class="tag-manage-list">' + deletedRows + "</ul>"
        : '<p class="page-empty">没有删除记录。</p>') +
      "</section>" +
      "</div>"
    );
  }

  function paintTagsPage() {
    els.main.innerHTML = tagsPageHTML();
    if (state.renamingTag) {
      var input = $("#tagRenameInput");
      if (input) {
        input.focus();
        try { input.select(); } catch (e) { /* ignore */ }
      }
    }
  }

  function startRenameTag(name) {
    state.renamingTag = name;
    state.tagColorOpen = null;
    paintTagsPage();
  }

  function cancelRenameTag() {
    state.renamingTag = null;
    paintTagsPage();
  }

  function toggleTagColorPicker(name) {
    if (state.renamingTag) {
      toast("先保存或取消改名，再设置颜色");
      return;
    }
    state.tagColorOpen = state.tagColorOpen === name ? null : name;
    paintTagsPage();
    var open = state.tagColorOpen && $(".tag-color-row");
    if (open && open.scrollIntoView) {
      try { open.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ }
    }
  }

  async function saveTagColor(name, color) {
    color = TAG_COLOR_IDS.indexOf(color) >= 0 ? color : "";
    try {
      var data = await api.endpoints.tagAction(
        { action: "color", name: name, color: color }, "设置颜色失败"
      );
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      state.tagColorOpen = null;
      // 条目里缓存的 tagColors 已过期：下次打开报告重新取数
      state.reportAt = 0;
      state.weeklyAt = 0;
      state.report = null;
      state.weekly = null;
      paintTagsPage();
      toast(color ? "已设置「" + name + "」的颜色" : "已恢复「" + name + "」的默认颜色");
    } catch (e) {
      toast((e && e.message) || "设置颜色失败，请稍后重试");
    }
  }

  async function saveTagRename() {
    var input = $("#tagRenameInput");
    if (!input) return;
    var oldName = input.dataset.old;
    var newName = normalizeTag(input.value);
    var err = $("#tagManageError");
    if (!newName) {
      if (err) err.textContent = "标签 1–5 个字（尽量 2 字），不写 AI，且不能含、,;／/|<>";
      input.focus();
      return;
    }
    if (newName === oldName) {
      cancelRenameTag();
      return;
    }
    var saveBtn = $(".tag-rename-save");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "保存中…";
    }
    try {
      var data = await api.endpoints.tagAction(
        { action: "rename", from: oldName, name: newName }, "改名失败"
      );
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      state.renamingTag = null;
      // 标签改名后会映射到历史条目，清掉报告缓存让下次打开重新取数
      state.reportAt = 0;
      state.weeklyAt = 0;
      paintTagsPage();
      toast("已把「" + oldName + "」改为「" + newName + "」");
    } catch (e) {
      if (err) err.textContent = (e && e.message) || "改名失败，请稍后重试";
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存";
      }
    }
  }

  async function renderTags() {
    var seq = ++state.renderSeq;
    setContext("标签管理");
    document.title = "标签管理 · AI 日报";
    showSkeleton();
    await loadPreset(true);
    if (seq !== state.renderSeq) return;
    paintTagsPage();
  }

  async function refreshTagsPage() {
    await loadPreset(true);
    if (state.route.view === "tags") paintTagsPage();
  }

  async function addPresetFromPage() {
    var input = $("#tagAddInput");
    var err = $("#tagManageError");
    var name = normalizeTag(input && input.value);
    if (!name) {
      if (err) err.textContent = "标签 1–5 个字（尽量 2 字），不写 AI，且不能含、,;／/|<>";
      if (input) input.focus();
      return;
    }
    try {
      var data = await api.endpoints.tagAction({ action: "add", name: name }, "添加失败");
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      paintTagsPage();
      toast("已添加标签「" + name + "」");
    } catch (e) {
      if (err) err.textContent = (e && e.message) || "添加失败，请稍后重试";
    }
  }

  async function deletePresetTag(name) {
    if (!window.confirm("删除预设标签「" + name + "」？\n删除后整理任务不会再自动加回，可在「用户删除的标签」里恢复。")) return;
    try {
      var data = await api.endpoints.tagAction({ action: "delete", name: name }, "删除失败");
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      await refreshTagsPage();
      toast("已删除标签「" + name + "」");
    } catch (e) {
      toast((e && e.message) || "删除失败，请稍后重试");
    }
  }

  async function restorePresetTag(name) {
    try {
      var data = await api.endpoints.tagAction({ action: "restore", name: name }, "恢复失败");
      state.presetTags = data.preset || [];
      state.presetDeleted = data.deleted || [];
      state.presetTagsAt = Date.now();
      await refreshTagsPage();
      toast("已恢复标签「" + name + "」");
    } catch (e) {
      toast((e && e.message) || "恢复失败，请稍后重试");
    }
  }

  /* ------------------------------------------------------------ feedback summary */
  function fbKindName(kind) {
    return kind === "weekly" ? "周报" : "日报";
  }

  function fbTypeName(type) {
    if (type === "suggestion") return "建议";
    if (type === "useful") return "有用";
    return "不感兴趣";
  }

  function shortStamp(iso) {
    var s = String(iso || "");
    if (s.length < 16) return s;
    return s.slice(5, 10) + " " + s.slice(11, 16);
  }

  async function loadFeedbackSummary(force) {
    if (!force && state.feedbackSummary && Date.now() - state.feedbackSummaryAt < LIST_TTL) {
      return state.feedbackSummary;
    }
    var data = await api.endpoints.getFeedbackSummary();
    state.feedbackSummary = data;
    state.feedbackSummaryAt = Date.now();
    return data;
  }

  function feedbackItems() {
    return (state.feedbackSummary && Array.isArray(state.feedbackSummary.items))
      ? state.feedbackSummary.items : [];
  }

  function feedbackRecordKind(rec) {
    return rec && rec.kind === "weekly" ? "weekly" : "daily";
  }

  function feedbackFiltered() {
    var type = state.feedbackType;
    var kind = state.feedbackKind;
    return feedbackItems().filter(function (it) {
      return (type === "all" || it.type === type) &&
        (kind === "all" || feedbackRecordKind(it) === kind);
    });
  }

  function feedbackCountBy(match) {
    return feedbackItems().filter(match).length;
  }

  function fbDateLabel(rec) {
    if (feedbackRecordKind(rec) === "weekly") return rec.weekLabel || cnDate(rec.date);
    return cnDate(rec.date);
  }

  function feedbackToolbarHTML() {
    var typeDefs = [["all", "全部"], ["not_interested", "不感兴趣"], ["useful", "有用"], ["suggestion", "建议"]];
    var kindDefs = [["all", "全部"], ["daily", "日报"], ["weekly", "周报"]];
    var typeRow = typeDefs.map(function (d) {
      var count = d[0] === "all"
        ? feedbackItems().length
        : feedbackCountBy(function (it) { return it.type === d[0]; });
      var active = state.feedbackType === d[0];
      return (
        '<button type="button" class="fb-filter' + (active ? " is-active" : "") + '"' +
        ' data-fb-type="' + d[0] + '" aria-pressed="' + (active ? "true" : "false") + '">' +
        esc(d[1]) + '<span class="fb-filter-count">' + count + "</span></button>"
      );
    }).join("");
    var kindRow = kindDefs.map(function (d) {
      var count = d[0] === "all"
        ? feedbackItems().length
        : feedbackCountBy(function (it) { return feedbackRecordKind(it) === d[0]; });
      var active = state.feedbackKind === d[0];
      return (
        '<button type="button" class="fb-filter' + (active ? " is-active" : "") + '"' +
        ' data-fb-kind="' + d[0] + '" aria-pressed="' + (active ? "true" : "false") + '">' +
        esc(d[1]) + '<span class="fb-filter-count">' + count + "</span></button>"
      );
    }).join("");
    return (
      '<div class="fb-filter-row" role="group" aria-label="按反馈类型筛选">' + typeRow + "</div>" +
      '<div class="fb-filter-row" role="group" aria-label="按内容类型筛选">' + kindRow + "</div>"
    );
  }

  function feedbackCardHTML(rec) {
    var kind = feedbackRecordKind(rec);
    var type = rec.type === "suggestion" || rec.type === "useful" ? rec.type : "not_interested";
    var badgeClass = type === "suggestion" ? "is-suggestion" : (type === "useful" ? "is-useful" : "is-ni");
    var head =
      '<div class="fb-card-head">' +
      '<span class="fb-badge ' + badgeClass + '">' +
      fbTypeName(type) + "</span>" +
      '<span class="fb-kind">' + fbKindName(kind) + "</span>" +
      '<span class="fb-date">' + esc(fbDateLabel(rec)) + "</span>" +
      "</div>";
    var reason = type === "useful" ? "" : '<p class="fb-reason">' + esc(rec.reason) + "</p>";
    var target = "";
    if (type === "not_interested" || type === "useful") {
      var bits = [];
      if (rec.section) bits.push(rec.section);
      if (rec.number) bits.push("#" + rec.number);
      target =
        '<p class="fb-target">' +
        (rec.title ? '<span class="fb-target-title">' + esc(rec.title) + "</span>" : "") +
        (bits.length ? '<span class="fb-target-meta">' + esc(bits.join(" · ")) + "</span>" : "") +
        "</p>";
    }
    var fbId = rec.id || "";
    var delBtn = !api.can("feedback-delete") ? "" :
      '<button type="button" class="fb-del" data-fb-del="' + esc(fbId) + '"' +
      ' data-del-type="' + esc(type) + '" data-del-kind="' + kind + '"' +
      ' data-del-date="' + esc(rec.date || "") + '" data-del-item-id="' + esc(rec.itemId || "") + '"' +
      ' data-confirm="0" title="删除这条反馈，删除后不再用于调整后续内容">删除</button>';
    var foot =
      '<div class="fb-card-foot">' +
      '<span class="fb-time">提交于 ' + esc(shortStamp(rec.updatedAt || rec.createdAt)) + "</span>" +
      '<span class="fb-card-actions">' +
      '<button type="button" class="fb-jump" data-kind="' + kind + '"' +
      ' data-date="' + esc(rec.date || "") + '"' +
      ' data-title="' + esc(rec.title || "") + '">' +
      (type === "suggestion" ? "打开这一期" : "查看原条目") +
      "</button>" + delBtn + "</span></div>";
    return '<article class="fb-card" data-fb-id="' + esc(fbId) + '">' +
      head + reason + target + foot + "</article>";
  }

  function feedbackListHTML() {
    var items = feedbackItems();
    if (!items.length) {
      return '<p class="page-empty">还没有反馈。在日报或周报条目上点「不感兴趣」，或在文末写整期建议，就会出现在这里。</p>';
    }
    var rows = feedbackFiltered();
    if (!rows.length) return '<p class="page-empty">这个筛选下没有反馈。</p>';
    return '<div class="fb-list">' + rows.map(feedbackCardHTML).join("") + "</div>";
  }

  function feedbackTopicsHTML() {
    var topics = (state.feedbackSummary && state.feedbackSummary.topics) || {};
    var blocks = ["daily", "weekly"].map(function (kind) {
      var list = Array.isArray(topics[kind]) ? topics[kind] : [];
      var chips = list.length
        ? list.map(function (t) {
          return '<span class="fb-topic">' + esc(t.name) + "<i>" + (t.count || 0) + "</i></span>";
        }).join("")
        : '<span class="fb-muted">暂无</span>';
      return (
        '<div class="fb-topic-block">' +
        '<span class="fb-topic-kind">' + fbKindName(kind) + "</span>" +
        '<div class="fb-topic-chips">' + chips + "</div></div>"
      );
    }).join("");
    return (
      '<section class="fb-topics">' +
      '<h2>题材分布 <span class="fb-h2-note">不感兴趣，按摘要口径</span></h2>' +
      blocks + "</section>"
    );
  }

  function fbStatCell(kind, type, count) {
    return (
      '<div class="fb-stat">' +
      '<span class="fb-stat-label">' + fbKindName(kind) + " · " + fbTypeName(type) + "</span>" +
      '<span class="fb-stat-num">' + (count || 0) + "<i>条</i></span></div>"
    );
  }

  function feedbackPageHTML() {
    var data = state.feedbackSummary || {};
    var counts = data.counts || {};
    var daily = counts.daily || {};
    var weekly = counts.weekly || {};
    var records = data.records || { total: 0, effective: 0 };
    var digests = data.digests || {};
    var updated = digests.unified || digests.daily || digests.weekly;
    var meta = "原始记录 " + (records.total || 0) + " 条 · 去重后生效 " + (records.effective || 0) + " 条" +
      (updated ? " · 摘要最近更新 " + shortStamp(updated) : " · 摘要尚未生成");
    return (
      '<div class="page fb-page">' +
      "<h1>反馈汇总</h1>" +
      '<p class="page-sub">这里汇总你写下的、会进入生成任务的反馈：它们会同步进 ' +
      "<code>反馈/偏好摘要.md</code>，日报与周报生成任务读取同一份摘要，" +
      "成为下一次选题与写法的依据：在周报提的反馈对日报同样生效，反之亦然。" +
      "「不感兴趣」与「有用」都按条目去重、只保留最新一条；整期建议全部保留。" +
      "可以点卡片上的「删除」移除一条反馈；要修改「不感兴趣」的原因，请回到原条目操作。</p>" +
      '<div class="fb-stat-grid">' +
      fbStatCell("daily", "not_interested", daily.notInterested) +
      fbStatCell("daily", "useful", daily.useful) +
      fbStatCell("daily", "suggestion", daily.suggestions) +
      fbStatCell("weekly", "not_interested", weekly.notInterested) +
      fbStatCell("weekly", "useful", weekly.useful) +
      fbStatCell("weekly", "suggestion", weekly.suggestions) +
      "</div>" +
      '<p class="fb-meta">' + esc(meta) + "</p>" +
      feedbackTopicsHTML() +
      '<section class="fb-list-sec">' +
      '<h2>反馈清单 <span class="fb-h2-note">' + (records.effective || 0) + " 条生效</span></h2>" +
      '<div class="fb-toolbar" id="fbToolbar">' + feedbackToolbarHTML() + "</div>" +
      '<div id="fbList">' + feedbackListHTML() + "</div>" +
      "</section>" +
      '<p class="fb-foot">摘要只收录每类最近 80 条；「应用原则」（按你写的原因原文长期生效、' +
      "不设期数、不套用统一降权模板等）写在摘要文件末尾，生成任务会一并读取。</p>" +
      "</div>"
    );
  }

  function paintFeedbackList() {
    var toolbar = $("#fbToolbar");
    if (toolbar) toolbar.innerHTML = feedbackToolbarHTML();
    var list = $("#fbList");
    if (list) list.innerHTML = feedbackListHTML();
  }

  function paintFeedbackPage() {
    els.main.innerHTML = feedbackPageHTML();
  }

  async function renderFeedback() {
    var seq = ++state.renderSeq;
    setContext("反馈汇总");
    document.title = "反馈汇总 · AI 日报";
    showSkeleton();
    try {
      await loadFeedbackSummary(false);
    } catch (err) {
      if (seq !== state.renderSeq) return;
      showError(err);
      return;
    }
    if (seq !== state.renderSeq) return;
    paintFeedbackPage();
  }

  function openFeedbackSource(btn) {
    var kind = btn.dataset.kind === "weekly" ? "weekly" : "daily";
    var date = btn.dataset.date || "";
    if (!date) return;
    var title = btn.dataset.title || "";
    var same = kind === "weekly"
      ? (state.route.view === "weekly" && state.route.date === date)
      : (state.route.view === "report" && state.route.date === date);
    if (same) {
      if (title) jumpTo({ kind: "item", title: title });
      return;
    }
    if (title) state.pendingJump = { kind: "item", title: title };
    location.hash = (kind === "weekly" ? "#/weekly/" : "#/date/") + date;
  }

  async function handleFbDelete(btn) {
    if (btn.dataset.confirm !== "1") {
      feedbackPageConfirm.arm(btn);
      return;
    }
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "删除中…";
    var payload = {
      id: btn.dataset.fbDel || "",
      type: btn.dataset.delType || "",
      kind: btn.dataset.delKind || "daily",
      date: btn.dataset.delDate || "",
      itemId: btn.dataset.delItemId || ""
    };
    try {
      await api.endpoints.deleteFeedback(payload, "删除失败");
      feedbackPageConfirm.clear();
      await loadFeedbackSummary(true);
      paintFeedbackPage();
      toast("已删除这条反馈");
    } catch (err) {
      feedbackPageConfirm.disarm(btn);
      toast((err && err.message) || "删除失败，请稍后重试");
    }
  }

  /* ------------------------------------------------------------ markdown render */
  function bodyHTML(blocks) {
    return (blocks || []).map(function (b) {
      if (b.type === "ul") {
        return "<ul>" + b.items.map(function (li) { return "<li>" + li + "</li>"; }).join("") + "</ul>";
      }
      return "<p>" + b.html + "</p>";
    }).join("\n");
  }

  function metaBlockquote(d) {
    var lines = [];
    if (d.coverage) lines.push("统计口径：" + esc(d.coverage));
    if (d.compiledAt) lines.push("整理时间：" + esc(d.compiledAt));
    (d.notes || []).forEach(function (n) { lines.push(esc(n)); });
    if (!lines.length) return "";
    return "<blockquote><p>" + lines.join("<br>") + "</p></blockquote>";
  }

  function itemBlockHTML(it, inner) {
    return '<div class="item-block" data-item-id="' + esc(it.id) + '" data-tags="' +
      esc(JSON.stringify(it.tags || [])) + '">' + inner + "</div>";
  }

  function sectionBlock(s, opts) {
    opts = opts || {};
    var interactive = opts.feedback !== false;
    if (s.kind === "domestic" || s.kind === "international" || s.kind === "generic" ||
        s.kind === "hotspots") {
      var items = (s.items || []).map(function (it) {
        var out = '<h3 id="item-' + esc(it.id) + '">' + it.number + ". " + it.titleHtml + "</h3>";
        if (interactive) out += itemTagsHTML(it);
        out += bodyHTML(it.body);
        if (it.observation) {
          out += '<blockquote class="obs"><p>观察：' + it.observation.html + "</p></blockquote>";
        }
        if (interactive) out += feedbackActionHTML(it.id, it.title, s.title);
        return itemBlockHTML(it, out);
      }).join("\n");
      return "<h2>" + esc(s.title) + "</h2>\n" + items;
    }
    if (s.kind === "headlines") {
      var hlItems = (s.items || []).map(function (it) {
        var out = '<h3 id="item-' + esc(it.id) + '">' + it.number + ". " + it.titleHtml + "</h3>";
        if (interactive) out += itemTagsHTML(it);
        out += bodyHTML(it.body);
        if (it.insight) {
          out += '<blockquote class="obs insight"><p>洞察：' + it.insight.html + "</p></blockquote>";
        }
        if (interactive) out += feedbackActionHTML(it.id, it.title, s.title);
        return itemBlockHTML(it, out);
      }).join("\n");
      return '<h2 class="headlines-title">' + esc(s.title) + "</h2>\n" + hlItems;
    }
    if (s.kind === "trends") {
      var lis = (s.items || []).map(function (it) {
        return '<li id="item-' + esc(it.id) + '"><p><strong>' + it.titleHtml + "</strong>" + (it.html ? " " + it.html : "") + "</p></li>";
      }).join("\n");
      return "<h2>" + esc(s.title) + "</h2>\n<ol>\n" + lis + "\n</ol>";
    }
    if (s.kind === "watchlist") {
      var wlis = (s.items || []).map(function (it) {
        return '<li id="item-' + esc(it.id) + '"><p><strong>' + (it.date ? esc(it.date) + " · " : "") + it.titleHtml + "</strong>" +
          (it.html ? " " + it.html : "") + "</p>" +
          (interactive ? feedbackActionHTML(it.id, it.title, s.title) : "") + "</li>";
      }).join("\n");
      return "<h2>" + esc(s.title) + "</h2>\n<ul class=\"watch-list\">\n" + wlis + "\n</ul>";
    }
    if (s.kind === "sources") {
      var out = "<h2>" + esc(s.title) + "</h2>";
      (s.groups || []).forEach(function (g) {
        if (g.name && g.name !== "信息源") {
          out += "\n<p><strong>" + esc(g.name) + "</strong></p>";
        }
        out += "\n<ul>\n" + (g.items || []).map(function (it) {
          return '<li><a href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">' + esc(it.title) + "</a></li>";
        }).join("\n") + "\n</ul>";
      });
      return out;
    }
    return "";
  }

  function markdownHTML(d, opts) {
    opts = opts || {};
    var html = "<h1>" + esc(d.title) + "</h1>";
    html += metaBlockquote(d);
    html += tagFilterBarHTML(d);

    var hl = (d.sections || []).filter(function (s) { return s.kind === "highlights"; })[0];
    if (d.highlights && d.highlights.length) {
      html += "\n<h2>" + esc(hl ? hl.title : (d.kind === "weekly" ? "本周速览" : "今日速览")) + "</h2>";
      html += "\n<ul>\n" + d.highlights.map(function (h) {
        return '<li id="item-' + esc(h.id) + '">' + h.fullHtml + "</li>";
      }).join("\n") + "\n</ul>";
    }

    (d.sections || []).forEach(function (s) {
      if (s.kind === "highlights") return;
      var block = sectionBlock(s, opts);
      if (block) {
        html += "\n<section class=\"sec\" data-sec=\"" + esc(s.kind) + "\">\n<hr>\n" + block + "\n</section>";
      }
    });

    if (d.disclaimer) {
      html += "\n<hr>\n<blockquote><p>" + esc(d.disclaimer) + "</p></blockquote>";
    }
    return html;
  }

  function footerHTML(d, kind) {
    var weekly = kind === "weekly";
    var base = weekly ? "#/weekly/" : "#/date/";
    var nav = [];
    if (d.olderDate) {
      nav.push('<a href="' + base + d.olderDate + '">← 上一期 · ' + shortCn(d.olderDate) + "</a>");
    }
    if (d.newerDate) {
      nav.push('<a href="' + base + d.newerDate + '">下一期 · ' + shortCn(d.newerDate) + " →</a>");
    }
    var headlineCount = (d.sections || []).reduce(function (n, s) {
      return n + (s.kind === "headlines" ? (s.items || []).length : 0);
    }, 0);
    return (
      '<footer class="doc-footer">' +
      '<div class="nav-group">' + (nav.join("") || '<span style="color:var(--text-caption)">没有更多</span>') + "</div>" +
      '<div class="nav-group">' +
      '<button class="link-btn" id="btnShare" type="button">复制链接</button>' +
      readToggleHTML(d.date, weekly ? "weekly" : "daily") +
      '<a href="' + (weekly ? "#/weeklies" : "#/archive") + '">' + (weekly ? "全部周报" : "全部日报") + "</a>" +
      "</div>" +
      "</footer>" +
      '<p class="doc-footnote">' + (weekly ? "每周六由 dsh 独立检索整理" : "每日 07:00 由 dsh 整理") +
      ' · Markdown 为唯一底稿 · 共 ' + d.itemCount + (weekly ? " 条热点" : " 条") +
      (headlineCount ? " · 重磅 " + headlineCount + " 条" : "") + "</p>"
    );
  }

  /* ------------------------------------------------------------ sidebar */
  function currentScopeList() {
    return state.sidebarScope === "weekly" ? state.weeklies : state.reports;
  }

  function filteredReports() {
    var source = currentScopeList();
    var q = state.filter.trim().toLowerCase();
    if (!q) return source;
    return source.filter(function (r) {
      return r.date.indexOf(q) >= 0 ||
        (r.title || "").toLowerCase().indexOf(q) >= 0 ||
        (r.lead || "").toLowerCase().indexOf(q) >= 0 ||
        (r.weekLabel || "").toLowerCase().indexOf(q) >= 0;
    });
  }

  function issueListHTML(reports) {
    var weekly = state.sidebarScope === "weekly";
    var source = currentScopeList();
    if (!reports.length) {
      return '<div class="issue-empty">' + (source.length
        ? "没有匹配的" + (weekly ? "周报" : "日报")
        : (weekly ? "还没有周报" : "还没有日报")) + "</div>";
    }
    var groups = {};
    reports.forEach(function (r) {
      var m = r.date.slice(0, 7);
      (groups[m] = groups[m] || []).push(r);
    });
    return Object.keys(groups).sort().reverse().map(function (m) {
      var rows = groups[m].map(function (r) {
        var active = weekly
          ? state.route.view === "weekly" && state.weekly && state.weekly.date === r.date
          : state.route.view === "report" && state.report && state.report.date === r.date;
        var href = (weekly ? "#/weekly/" : "#/date/") + r.date;
        var label = weekly ? "W" + r.date.slice(5) : r.date.slice(5);
        return (
          '<a class="issue-item' + (active ? " active" : "") + '" href="' + href + '" data-date="' + r.date + '"' +
          (weekly ? ' title="' + esc(r.weekLabel || "") + '"' : "") +
          (active ? ' aria-current="page"' : "") + ">" +
          readDotHTML("issue-dot", r.date, weekly ? "weekly" : "daily") +
          '<span class="issue-date">' + esc(label) + "</span>" +
          '<span class="issue-weekday">' + (weekly ? "周报" : esc(r.weekday || "")) + "</span>" +
          '<span class="issue-count">' + r.itemCount + " 条</span>" +
          "</a>"
        );
      }).join("");
      return '<div class="issue-group"><div class="issue-group-title">' + monthCn(m) + "</div>" + rows + "</div>";
    }).join("");
  }

  function renderIssueList() {
    if (!els.issueList) return;
    var weekly = state.sidebarScope === "weekly";
    var source = currentScopeList();
    var list = filteredReports();
    els.issueList.innerHTML = issueListHTML(list);
    if (els.sidebarTitle) els.sidebarTitle.textContent = weekly ? "周报档案" : "日报档案";
    if (els.tabDaily) {
      els.tabDaily.classList.toggle("active", !weekly);
      els.tabDaily.setAttribute("aria-selected", weekly ? "false" : "true");
    }
    if (els.tabWeekly) {
      els.tabWeekly.classList.toggle("active", weekly);
      els.tabWeekly.setAttribute("aria-selected", weekly ? "true" : "false");
    }
    if (els.sidebarCount) {
      els.sidebarCount.textContent = source.length
        ? (state.filter ? list.length + "/" + source.length : String(source.length)) + " 期"
        : "";
    }
    if (els.sidebarStatus) {
      if (!source.length) {
        els.sidebarStatus.textContent = weekly ? "还没有周报" : "正在载入…";
      } else {
        var total = source.reduce(function (a, r) { return a + r.itemCount; }, 0);
        els.sidebarStatus.textContent = "共 " + source.length + " 期 · " + total + " 条";
      }
    }
    var active = $(".issue-item.active", els.issueList);
    if (active && active.scrollIntoView) {
      try { active.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ }
    }
  }

  function aboutHTML() {
    var live = api.can("live-content");
    var intro = live
      ? "这是每日 AI 行业日报与每周热门动态周报的网页阅读版。Markdown 底稿分别放在 <code>日报/</code> 与 <code>周报/</code>，页面只负责渲染与导航，不改写原文。"
      : "这是每日 AI 行业日报与每周热门动态周报的网页阅读版，发布为只读静态站点；内容在每期生成后同步，页面只负责渲染与导航。";
    var weekly = live
      ? "周报不汇总近一周日报。它由独立任务按 <code>prompt/周报提示词.md</code> 重新检索覆盖期（最近一个完整结束的周六至周五，共 7 天）的公开热门动态，按影响力重新选题，写入 <code>周报/AI周报_YYYY-MM-DD.md</code>（文件日期为覆盖期最后一天，即周五）。左侧「周报」标签可切换浏览。"
      : "周报不汇总近一周日报。它由独立任务重新检索覆盖期（最近一个完整结束的周六至周五，共 7 天）的公开热门动态，按影响力重新选题。左侧「周报」标签可切换浏览。";
    var flowLast = live
      ? "<li>落盘到 <code>日报/AI日报_YYYY-MM-DD.md</code>，本页读取目录即时生效。</li>"
      : "<li>成稿后由发布脚本同步到静态站点，本页显示最近一次发布的内容。</li>";
    var generation = api.can("generation")
      ? "<h2>生成状态</h2><p>每日任务成稿后会写一条台账（自检结果、条数、耗时），下面显示最近记录与 7 天成败。</p>" +
        '<div id="genStatus" class="gen-status">正在读取生成台账…</div>'
      : "";
    var hasWrites = api.can("item-feedback") || api.can("suggestions") ||
      api.can("tag-edit") || api.can("tag-manage") || api.can("feedback-page") ||
      api.can("read-state") || api.can("favorites");
    var reading = [
      "<li>左侧「日报档案」可切换日期；手机上点左上角菜单展开。</li>",
      "<li>手机上在任意页面从左向右滑动，也能打开侧边栏（等同点左上角菜单按钮）；侧边栏打开后向左滑动可收起。</li>",
      "<li>右上角搜索（快捷键 <code>/</code>）可跨全部历史日报检索标题、正文与信息源。</li>",
      "<li>每期标题下方的「标签筛选」可按标签只看或排除条目；设置保存在本机，日报与周报通用。</li>",
      "<li>右上角切换深浅色；设置保存在本机浏览器。</li>",
      "<li>条目上的「有用 / 不感兴趣 / 收藏 / 分享」按钮默认靠右；点右上角「显示设置」可以改为靠左。设置保存在本机浏览器，日报与周报通用。</li>",
      api.can("item-feedback") || api.can("suggestions")
        ? "<li>动态与重磅新闻等条目有「有用」和「不感兴趣」两个按钮（「本周速览」和「值得跟踪的主线」不设按钮；2026-12-31 前日报的「今日速览」同样不设）：点赞「有用」会作为正向偏好，让后续多写同类内容；拇指向下表示「不感兴趣」，需填写原因。已反馈的条目点蓝色拇指进入修改表单，表单里的「撤销反馈」需二次确认。文末还能提交整期建议；反馈会用于优化后续日报与周报。</li>"
        : "",
      api.can("tag-edit") || api.can("tag-manage")
        ? "<li>每条要点可加标签：报告生成时整理者会先选预设标签；你在条目上新增的标签会自动进入预设列表。标签建议右侧的 × 可把不合适分类的标签从待选列表移除（也可在「标签管理」里增删、改名、恢复），用户删除的标签不会被整理任务自动加回。</li>"
        : "",
      api.can("feedback-page")
        ? "<li>侧栏「反馈」把写过的所有反馈汇到一处：生效条数、题材分布和可筛选清单，可跳回原条目修改或撤销。</li>"
        : "",
      api.can("read-state")
        ? "<li>每期文末的「标为已读 / 已读」可切换已读状态；未读的期在左侧档案和「全部日报」页显示蓝色圆点。状态保存在服务端，刷新与换浏览器都会保留，默认未读。</li>"
        : "",
      api.can("favorites")
        ? "<li>条目按钮里的书签可收藏或取消收藏；侧栏「收藏」页汇总所有收藏，点标题直达原条目。</li>"
        : "",
      "<li>阅读位置会按日期记住：重新打开同一期会回到上次读到的位置；超过 3 天未再打开会自动失效、从头开始，标为已读后也会清零。</li>",
      "<li>支持打印 / 存 PDF，会自动隐藏导航与按钮。</li>"
    ].join("");
    return (
      '<div class="page markdown">' +
      "<h1>关于这个日报</h1>" +
      "<p>" + intro + "</p>" +
      (hasWrites
        ? ""
        : '<p class="about-note">只读站点不提供反馈、标签编辑、已读标记与反馈汇总，页面上也不显示这些入口。</p>') +
      "<h2>周报（每周六）</h2>" +
      "<p>" + weekly + "</p>" +
      "<h2>每天 07:00 的生成流程</h2>" +
      "<ol>" +
      "<li>按「锚点 → 关键词矩阵 → 原文 → 补漏」四轮检索，先列候选表，再按来源级别筛选。</li>" +
      "<li>核对事件日期与发布时间，剔除旧闻；行情标注「上一交易日」，二手信源降级为「据报」。</li>" +
      "<li>按固定版式写成 Markdown：国外动态、国内动态、主线观察、信息源（2026-12-31 起不再有「今日速览」章节）。</li>" +
      flowLast +
      "</ol>" +
      "<h2>阅读与导航</h2>" +
      "<ul>" +
      reading +
      "</ul>" +
      generation +
      "<h2>数据与边界</h2>" +
      "<p>内容整理自公开报道，涉及估值、并购、订单与监管调查的表述以官方公告或原始报道为准；标注「待确认」的事项尚无官方口径。相关事项存在变数，不构成投资建议。</p>" +
      "</div>"
    );
  }

  function showSkeleton() {
    els.main.innerHTML =
      '<div class="skeleton">' +
      '<div class="sk sk-h1"></div>' +
      '<div class="sk sk-line w90"></div>' +
      '<div class="sk sk-line w90"></div>' +
      '<div class="sk sk-line w70"></div>' +
      '<div class="sk sk-block"></div>' +
      '<div class="sk sk-line w90"></div>' +
      '<div class="sk sk-line w70"></div>' +
      "</div>";
  }

  function showState(title, text, actions) {
    els.main.innerHTML =
      '<div class="state"><h1>' + esc(title) + "</h1><p>" + text + "</p>" +
      (actions || "") + "</div>";
  }

  function showError(err) {
    showState(
      "页面没能加载",
      esc((err && err.message) || "未知错误") + "。请确认本地服务仍在运行。",
      '<div class="state-actions"><button class="btn" type="button" id="btnRetry">重新加载</button>' +
        '<a class="btn" href="#/archive">全部日报</a></div>'
    );
    // 重试按钮由 errorStateWidget 通过主区域委托监听处理。
  }

  function showEmpty() {
    setContext("");
    document.title = "AI 日报";
    showState(
      "还没有日报",
      "把 Markdown 日报放到 <code>日报/AI日报_YYYY-MM-DD.md</code>，刷新页面就会自动出现。",
      '<div class="state-actions"><a class="btn" href="#/about">查看生成流程</a></div>'
    );
  }

  function showWeeklyEmpty() {
    setContext("周报");
    document.title = "AI 周报";
    showState(
      "还没有周报",
      "周报由每周六的独立任务检索最近一个完整周六至周五的热门动态生成，写入 <code>周报/AI周报_YYYY-MM-DD.md</code>（日期为覆盖期最后一天，即周五）后自动出现。",
      '<div class="state-actions"><a class="btn" href="#/about">查看生成说明</a><a class="btn" href="#/">返回日报</a></div>'
    );
  }

  /* ------------------------------------------------------------ render helpers */
  async function loadGenerationStatus() {
    var box = $("#genStatus");
    if (!box) return;
    try {
      var data = await api.endpoints.getGeneration(10);
      var summary = data.summary || {};
      var rows = data.log || [];
      var head = '<p class="gen-sum">最近 ' + (summary.days || 7) + " 天：成功 " +
        (summary.ok || 0) + " 次 · 失败 " + (summary.failed || 0) + " 次</p>";
      var list = rows.length
        ? rows.map(function (r) {
          var ok = r.status === "ok";
          var time = String(r.at || r.date || "").replace("T", " ").slice(0, 16);
          return '<div class="gen-row">' +
            '<span class="gen-badge ' + (ok ? "ok" : "bad") + '">' + (ok ? "通过" : "失败") + "</span>" +
            '<span class="gen-kind">' + (r.kind === "weekly" ? "周报" : "日报") + "</span>" +
            '<span class="gen-date">' + esc(r.date || "") + "</span>" +
            '<span class="gen-items">' + (r.items != null ? r.items + " 条" : "") + "</span>" +
            '<span class="gen-time">' + esc(time) + "</span>" +
            "</div>";
        }).join("")
        : '<p class="gen-empty">还没有生成记录。日报任务会在下次成稿后写入 <code>状态/生成记录.jsonl</code>。</p>';
      box.innerHTML = head + '<div class="gen-list">' + list + "</div>";
    } catch (err) {
      box.textContent = "生成台账暂不可读（不影响阅读）。";
    }
  }

  function renderAbout() {
    document.title = "关于 · AI 日报";
    setContext("关于");
    els.main.innerHTML = aboutHTML();
    renderIssueList();
    if (api.can("generation")) loadGenerationStatus();
  }

  /* ------------------------------------------------------------ favorites page */
  async function loadAllFavorites() {
    state.favorites = await api.endpoints.getFavorites();
    syncFavoriteMap();
    return state.favorites;
  }

  function favoritePageHTML() {
    var items = state.favorites || [];
    var sub = items.length
      ? "共 " + items.length + " 条 · 点标题直达原文；取消收藏后会从列表移除。"
      : "还没有收藏。在日报或周报条目上点书签按钮即可收藏。";
    var rows = items.map(function (it) {
      var kind = it.kind === "weekly" ? "weekly" : "daily";
      var bits = [kind === "weekly" ? "周报" : "日报", it.date || ""];
      if (it.section) bits.push(it.section);
      if (it.number) bits.push("#" + it.number);
      var href = itemHash(kind, it.date || "", it.itemId || "");
      return (
        '<div class="fav-row">' +
        '<a class="fav-link" href="' + esc(href) + '">' +
        '<span class="fav-meta">' + esc(bits.join(" · ")) + "</span>" +
        '<span class="fav-title">' + esc(it.title || "（无标题）") + "</span>" +
        "</a>" +
        '<button type="button" class="fav-remove" data-fav-remove data-kind="' + kind +
        '" data-date="' + esc(it.date || "") + '" data-item-id="' + esc(it.itemId || "") + '">取消收藏</button>' +
        "</div>"
      );
    }).join("");
    return (
      '<div class="page fav-page">' +
      "<h1>收藏</h1>" +
      '<p class="page-sub">' + esc(sub) + "</p>" +
      (items.length ? '<div class="fav-list">' + rows + "</div>" : '<p class="page-empty">还没有收藏。</p>') +
      "</div>"
    );
  }

  async function renderFavorites() {
    var seq = ++state.renderSeq;
    document.title = "收藏 · AI 日报";
    setContext("收藏");
    showSkeleton();
    try {
      await loadAllFavorites();
    } catch (err) {
      if (seq !== state.renderSeq) return;
      showError(err);
      return;
    }
    if (seq !== state.renderSeq) return;
    els.main.innerHTML = favoritePageHTML();
    renderIssueList();
  }

  async function removeFavorite(btn) {
    if (!btn || btn.disabled) return;
    var kind = btn.dataset.kind === "weekly" ? "weekly" : "daily";
    var date = btn.dataset.date || "";
    var itemId = btn.dataset.itemId || "";
    if (!date || !itemId) return;
    btn.disabled = true;
    try {
      await api.endpoints.setFavorite(
        { kind: kind, date: date, itemId: itemId, favorite: false }, "取消收藏失败"
      );
      state.favorites = (state.favorites || []).filter(function (f) {
        return !(f && f.kind === kind && f.date === date && f.itemId === itemId);
      });
      syncFavoriteMap();
      [state.report, state.weekly].forEach(function (doc) {
        if (!doc || doc.date !== date) return;
        doc.favorites = (doc.favorites || []).filter(function (f) {
          return !(f && f.itemId === itemId);
        });
      });
      els.main.innerHTML = favoritePageHTML();
      toast("已取消收藏");
    } catch (err) {
      btn.disabled = false;
      toast((err && err.message) || "取消收藏失败，请稍后重试");
    }
  }

  /* ------------------------------------------------------------ router */
  async function route() {
    var keepSidebar = state.keepSidebarOpen;
    state.keepSidebarOpen = false;
    closeSearch(true);
    if (!keepSidebar) closeSidebar(true);
    var next = parseHash();
    if ((next.view === "tags" && !api.can("tag-manage")) ||
        (next.view === "feedback" && !api.can("feedback-page")) ||
        (next.view === "favorites" && !api.can("favorites"))) {
      next = { view: "report", date: null };
      try { history.replaceState(null, "", "#/"); } catch (e) { /* ignore */ }
    }
    state.route = next;
    tagFilterWidget.close();
    window.scrollTo(0, 0);
    updateProgress();

    if (next.view === "archive" || next.view === "weeklies") {
      state.pendingJump = null;
      state.sidebarScope = next.view === "weeklies" ? "weekly" : "daily";
      await reports.renderArchive(state.sidebarScope);
      return;
    }
    if (next.view === "tags") {
      await renderTags();
      renderIssueList();
      return;
    }
    if (next.view === "feedback") {
      state.pendingJump = null;
      try {
        await Promise.all([reports.ensure("daily"), reports.ensure("weekly")]);
      } catch (err) { /* 侧栏列表加载失败不影响汇总页本身 */ }
      await renderFeedback();
      renderIssueList();
      return;
    }
    if (next.view === "favorites") {
      state.pendingJump = null;
      await renderFavorites();
      return;
    }
    if (next.view === "about") {
      state.pendingJump = null;
      renderAbout();
      return;
    }
    await reports.openDoc(next.view === "weekly" ? "weekly" : "daily", next);
  }

  async function refreshAll() {
    if (els.btnRefresh) els.btnRefresh.disabled = true;
    try {
      await Promise.all([reports.list("daily", true), reports.list("weekly", true)]);
      renderIssueList();
      var docKind = state.route.view === "weekly" ? "weekly"
        : (state.route.view === "report" ? "daily" : null);
      if (docKind) {
        await reports.refresh(docKind);
      } else if (state.route.view === "archive" || state.route.view === "weeklies") {
        await reports.renderArchive(state.route.view === "weeklies" ? "weekly" : "daily");
      } else if (state.route.view === "feedback") {
        state.feedbackSummaryAt = 0;
        await loadFeedbackSummary(true);
        paintFeedbackPage();
      }
      toast("已刷新");
    } catch (err) {
      toast("刷新失败");
    } finally {
      if (els.btnRefresh) els.btnRefresh.disabled = false;
    }
  }

  /* ------------------------------------------------------------ sidebar ops */
  function syncScrollLock() {
    var locked = !els.searchModal.hidden || els.layout.classList.contains("sidebar-open");
    document.body.classList.toggle("no-scroll", locked);
  }
  function isMobile() {
    return window.matchMedia && window.matchMedia("(max-width: 1023px)").matches;
  }
  function openSidebar() {
    closeSearch(true);
    els.layout.classList.add("sidebar-open");
    els.backdrop.hidden = false;
    els.btnSidebar.setAttribute("aria-expanded", "true");
    syncScrollLock();
  }
  function closeSidebar(immediate) {
    if (!els.layout.classList.contains("sidebar-open")) return;
    els.layout.classList.remove("sidebar-open");
    els.backdrop.hidden = true;
    if (isMobile()) els.btnSidebar.setAttribute("aria-expanded", "false");
    syncScrollLock();
    if (!immediate) els.btnSidebar.focus();
  }
  function toggleSidebar() {
    if (isMobile()) {
      if (els.layout.classList.contains("sidebar-open")) closeSidebar();
      else openSidebar();
      return;
    }
    var collapsed = els.layout.classList.toggle("sidebar-collapsed");
    try { localStorage.setItem("ai-report3-sidebar", collapsed ? "0" : "1"); } catch (e) { /* ignore */ }
    els.btnSidebar.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }
  function initSidebarState() {
    if (isMobile()) {
      els.btnSidebar.setAttribute("aria-expanded", "false");
      return;
    }
    var stored = null;
    try { stored = localStorage.getItem("ai-report3-sidebar"); } catch (e) { /* ignore */ }
    if (stored === "0") els.layout.classList.add("sidebar-collapsed");
    els.btnSidebar.setAttribute("aria-expanded", stored === "0" ? "false" : "true");
  }

  /* ------------------------------------------------------------ sidebar gestures */
  // 手机端在任意页面右滑打开侧边栏（等价于左上角菜单按钮），打开后左滑收起。
  // 手势模块独立 attach document 触摸监听，与主区域点击分派解耦。
  var sidebarGestures = (function () {
    function canOpen() {
      if (!isMobile()) return false;
      if (els.layout.classList.contains("sidebar-open")) return false;
      if (!els.searchModal.hidden || document.body.classList.contains("tf-sheet-open")) return false;
      return true;
    }
    function start(e) {
      state.sidebarSwipe = null;
      if (!isMobile() || e.touches.length !== 1) return;
      if (!els.searchModal.hidden || document.body.classList.contains("tf-sheet-open")) return;
      var target = e.target;
      if (target && target.closest &&
          target.closest("input, textarea, select, [contenteditable='true']")) return;
      var t = e.touches[0];
      if (els.layout.classList.contains("sidebar-open")) {
        state.sidebarSwipe = { x: t.clientX, y: t.clientY, action: "close" };
        return;
      }
      if (!canOpen()) return;
      state.sidebarSwipe = { x: t.clientX, y: t.clientY, action: "open" };
    }
    function end(e) {
      var startPoint = state.sidebarSwipe;
      state.sidebarSwipe = null;
      if (!startPoint || !e.changedTouches || !e.changedTouches.length) return;
      if (!isMobile()) return;
      if (!els.searchModal.hidden || document.body.classList.contains("tf-sheet-open")) return;
      var t = e.changedTouches[0];
      var dx = t.clientX - startPoint.x;
      var dy = t.clientY - startPoint.y;
      if (Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (startPoint.action === "close") {
        if (dx <= -60 && els.layout.classList.contains("sidebar-open")) closeSidebar();
        return;
      }
      if (dx >= 60 && canOpen()) openSidebar();
    }
    function cancel() {
      state.sidebarSwipe = null;
    }
    function attach() {
      document.addEventListener("touchstart", start, { passive: true });
      document.addEventListener("touchend", end, { passive: true });
      document.addEventListener("touchcancel", cancel, { passive: true });
    }
    return { attach: attach, start: start, end: end, cancel: cancel };
  })();

  /* ------------------------------------------------------------ search */
  var SEARCH_HISTORY_KEY = "ai-report3-search-history-v1";
  var SEARCH_RANGE_DAYS = { "7": 7, "30": 30 };
  var searchState = {
    q: "", scope: "all", sections: [], tags: [], range: "", from: "", to: "",
    favorite: false, unread: false, sort: "date", view: "list",
    limit: 40, offset: 0, total: 0, results: [], terms: [], facets: null,
    loading: false, error: "", seq: 0, more: false, timer: 0,
    ai: null, aiSeq: 0, collapsed: {}, filtersOpen: false, showSuggest: false
  };

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^$\{()|[\]\\]/g, "\\$&");
  }
  function highlightTerms(text, terms) {
    var safe = esc(text);
    if (!terms || !terms.length) return safe;
    var list = terms.filter(function (t) { return t; }).slice()
      .sort(function (a, b) { return b.length - a.length; });
    if (!list.length) return safe;
    try {
      return safe.replace(new RegExp("(" + list.map(escapeRegExp).join("|") + ")", "gi"), "<mark>$1</mark>");
    } catch (e) {
      return safe;
    }
  }
  function searchTimes() {
    var out = { from: "", to: "" };
    if (searchState.range === "custom") {
      out.from = searchState.from || "";
      out.to = searchState.to || "";
    } else if (SEARCH_RANGE_DAYS[searchState.range]) {
      var d = new Date();
      d.setDate(d.getDate() - (SEARCH_RANGE_DAYS[searchState.range] - 1));
      out.from = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }
    return out;
  }
  function currentReportInfo() {
    if (state.route.view === "weekly" && state.weekly && state.weekly.date) {
      return { kind: "weekly", date: state.weekly.date };
    }
    if (state.route.view === "report" && state.report && state.report.date) {
      return { kind: "daily", date: state.report.date };
    }
    return null;
  }
  function searchNarrowing() {
    return !!(searchState.q || searchState.sections.length || searchState.tags.length ||
      (searchState.range && searchState.range !== "custom") || searchState.from ||
      searchState.to || searchState.favorite || searchState.unread ||
      searchState.scope === "current");
  }
  function buildSearchParams(offset) {
    var times = searchTimes();
    var scope = searchState.scope;
    var from = times.from;
    var to = times.to;
    if (scope === "current") {
      var cur = currentReportInfo();
      if (cur) {
        scope = cur.kind;
        from = cur.date;
        to = cur.date;
      } else {
        scope = "all";
      }
    }
    return {
      q: searchState.q,
      scope: scope,
      section: searchState.sections.join(","),
      tags: searchState.tags.join(","),
      from: from,
      to: to,
      favorite: searchState.favorite ? "1" : "",
      unread: searchState.unread ? "1" : "",
      sort: searchState.sort,
      limit: searchState.limit,
      offset: offset || 0
    };
  }
  function loadSearchHistory() {
    try {
      var raw = localStorage.getItem(SEARCH_HISTORY_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr)
        ? arr.filter(function (x) { return typeof x === "string" && x; }).slice(0, 10)
        : [];
    } catch (e) {
      return [];
    }
  }
  function saveSearchHistory(q) {
    q = (q || "").trim();
    if (!q) return;
    var list = loadSearchHistory().filter(function (x) { return x !== q; });
    list.unshift(q);
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, 10))); } catch (e) { /* ignore */ }
  }
  function clearSearchHistory() {
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (e) { /* ignore */ }
  }
  function activeFilterCount() {
    return searchState.sections.length + searchState.tags.length +
      (searchState.favorite ? 1 : 0) + (searchState.unread ? 1 : 0) +
      (searchState.scope === "current" ? 0 :
        (((searchState.range && searchState.range !== "custom") ? 1 : 0) +
         ((searchState.from || searchState.to) ? 1 : 0)));
  }

  function renderSearchControls() {
    var scopeEl = $("#searchScope");
    var curInfo = currentReportInfo();
    if (searchState.scope === "current" && !curInfo) searchState.scope = "all";
    if (scopeEl) {
      $$("button", scopeEl).forEach(function (b) {
        var isCurrent = b.getAttribute("data-scope") === "current";
        if (isCurrent) {
          b.hidden = !curInfo;
          b.title = curInfo ? "只搜索当前报告（" + curInfo.date + "）" : "";
          b.setAttribute("aria-label", curInfo ? "只搜索当前报告 " + curInfo.date : "只搜索当前报告");
        }
        var on = b.getAttribute("data-scope") === searchState.scope;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    var toggle = $("#searchFilterToggle");
    if (toggle) toggle.setAttribute("aria-expanded", searchState.filtersOpen ? "true" : "false");
    var panel = $("#searchFilterPanel");
    if (panel) panel.hidden = !searchState.filtersOpen;
    var count = $("#searchFilterCount");
    if (count) {
      var n = activeFilterCount();
      count.hidden = !n;
      count.textContent = n ? String(n) : "";
    }
    var sortEl = $("#sfSort");
    if (sortEl) {
      $$("button", sortEl).forEach(function (b) {
        var on = b.getAttribute("data-sort") === searchState.sort;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    var viewEl = $("#searchView");
    if (viewEl) {
      $$("button", viewEl).forEach(function (b) {
        var on = b.getAttribute("data-view") === searchState.view;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    var askBtn = $("#searchAskBtn");
    if (askBtn) askBtn.hidden = !api.can("ai-qa");
  }

  function renderSearchFilters() {
    var facets = searchState.facets || { sections: [], tags: [] };
    var secBox = $("#sfSections");
    var secRow = $("#sfSectionRow");
    if (secBox) {
      secBox.innerHTML = (facets.sections || []).map(function (s) {
        var on = searchState.sections.indexOf(s.value) >= 0;
        return '<button type="button" class="search-chip' + (on ? " is-on" : "") +
          '" data-section="' + esc(s.value) + '" aria-pressed="' + (on ? "true" : "false") + '">' +
          esc(s.label) + "</button>";
      }).join("");
    }
    if (secRow) secRow.hidden = !(facets.sections || []).length;
    var tagBox = $("#sfTags");
    var tagRow = $("#sfTagRow");
    if (tagBox) {
      tagBox.innerHTML = (facets.tags || []).map(function (tag) {
        var on = searchState.tags.indexOf(tag) >= 0;
        return '<button type="button" class="search-chip' + (on ? " is-on" : "") +
          '" data-tag="' + esc(tag) + '" aria-pressed="' + (on ? "true" : "false") + '">' +
          esc(tag) + "</button>";
      }).join("");
    }
    if (tagRow) tagRow.hidden = !(facets.tags || []).length;
    var dateBox = $("#sfDates");
    var dateRow = $("#sfDateRow");
    var isCurrentScope = searchState.scope === "current";
    if (dateRow) dateRow.hidden = isCurrentScope;
    if (dateBox) {
      $$("button", dateBox).forEach(function (b) {
        var on = b.getAttribute("data-range") === searchState.range;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    var custom = $("#sfCustomDate");
    if (custom) custom.hidden = isCurrentScope || searchState.range !== "custom";
    var fromEl = $("#sfFrom");
    var toEl = $("#sfTo");
    if (fromEl && document.activeElement !== fromEl) fromEl.value = searchState.from || "";
    if (toEl && document.activeElement !== toEl) toEl.value = searchState.to || "";
    var statesBox = $("#sfStates");
    if (statesBox) {
      $$("button", statesBox).forEach(function (b) {
        var key = b.getAttribute("data-toggle");
        var on = key === "unread" ? searchState.unread : searchState.favorite;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    var favChip = $("#sfFavoriteChip");
    if (favChip) favChip.hidden = !api.can("favorites");
  }

  function renderSearchSuggest() {
    var box = $("#searchSuggest");
    if (!box) return;
    var q = searchState.q.trim().toLowerCase();
    if (!searchState.showSuggest || !q) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    var facets = searchState.facets || { tags: [], sourceNames: [] };
    var items = [];
    var seen = {};
    function add(value, kind) {
      if (!value || seen[value]) return;
      if (String(value).toLowerCase().indexOf(q) < 0) return;
      if (String(value).toLowerCase() === q) return;
      seen[value] = true;
      items.push({ value: value, kind: kind });
    }
    loadSearchHistory().forEach(function (h) { add(h, "最近"); });
    (facets.tags || []).forEach(function (t) { add(t, "标签"); });
    (facets.sourceNames || []).forEach(function (s) { add(s, "来源"); });
    items = items.slice(0, 8);
    if (!items.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML = '<span class="search-suggest-label">联想</span>' + items.map(function (it) {
      return '<button type="button" class="search-suggest-item" data-suggest="' + esc(it.value) + '">' +
        esc(it.value) + "<i>" + esc(it.kind) + "</i></button>";
    }).join("");
  }

  function renderSearchHome() {
    var listEl = $("#searchResultList");
    if (!listEl) return;
    var hist = loadSearchHistory();
    var facets = searchState.facets || { tags: [] };
    var html = '<div class="search-history">';
    if (hist.length) {
      html += '<div class="search-history-head"><h3>最近搜索</h3>' +
        '<button type="button" class="search-history-clear">清除记录</button></div>' +
        '<div class="search-history-chips">' + hist.map(function (h) {
          return '<button type="button" class="search-history-chip" data-history="' + esc(h) + '">' +
            esc(h) + "</button>";
        }).join("") + "</div>";
    }
    if ((facets.tags || []).length) {
      html += '<div class="search-history-head"><h3>热门标签（点击按标签筛选）</h3></div>' +
        '<div class="search-history-chips">' + facets.tags.slice(0, 12).map(function (t) {
          return '<button type="button" class="search-history-chip" data-quicktag="' + esc(t) + '">' +
            esc(t) + "</button>";
        }).join("") + "</div>";
    }
    html += '<p class="search-tip">可用空格分隔多个关键词（都要命中）、<code>"精确短语"</code>、' +
      '<code>-排除词</code>；点「筛选」按栏目、标签、时间、未读收窄结果。</p></div>';
    listEl.innerHTML = html;
  }

  function resultHTML(r, index, compactDate) {
    var weekly = r.source === "weekly";
    var label = weekly ? (r.weekLabel || r.date) : r.date;
    var where = r.where ? esc(r.where) : "速览";
    var favBtn = "";
    if (api.can("favorites") && r.favoritable && r.itemId) {
      favBtn = '<button type="button" class="search-fav' + (r.favorite ? " is-on" : "") +
        '" data-fav="' + index + '" aria-label="' + (r.favorite ? "取消收藏" : "收藏") +
        '" aria-pressed="' + (r.favorite ? "true" : "false") + '">' +
        (r.favorite ? "★" : "☆") + "</button>";
    }
    var tags = (r.tags || []).slice(0, 3).map(function (t) {
      return '<span class="result-tag">' + esc(t) + "</span>";
    }).join("");
    var hits = (searchState.terms && searchState.terms.length && r.hits)
      ? '<span class="result-hits">命中 ' + r.hits + " 处</span>"
      : "";
    return '<div class="search-result-wrap">' +
      '<button class="search-result" type="button" data-index="' + index + '">' +
      '<span class="result-top">' +
      (compactDate ? "" : '<span class="result-date">' + esc(label) + "</span>") +
      (weekly ? '<span class="result-source">周报</span>' : "") +
      '<span class="result-where">' + where + "</span>" + hits +
      "</span>" +
      '<span class="result-title">' + highlightTerms(r.title || "", searchState.terms) + "</span>" +
      '<span class="result-snippet">' + highlightTerms(r.snippet || "", searchState.terms) + "</span>" +
      (tags ? '<span class="result-tags">' + tags + "</span>" : "") +
      "</button>" + favBtn + "</div>";
  }

  function renderSearchTimeline() {
    var groups = [];
    var map = {};
    searchState.results.forEach(function (r, i) {
      var key = r.date || "";
      if (!map[key]) {
        map[key] = { date: r.date || "", weekday: r.weekday || "", items: [] };
        groups.push(map[key]);
      }
      map[key].items.push({ r: r, i: i });
    });
    return groups.map(function (g) {
      var collapsed = !!searchState.collapsed[g.date];
      var head = '<button type="button" class="search-timeline-head" data-timeline="' + esc(g.date) +
        '" aria-expanded="' + (collapsed ? "false" : "true") + '">' +
        '<span class="result-date">' + esc(g.date) + "</span>" +
        "<span>" + esc(g.weekday || "") + "</span>" +
        '<span class="search-timeline-count">' + g.items.length + " 条</span>" +
        '<span class="search-timeline-arrow">' + (collapsed ? "展开 ▸" : "收起 ▾") + "</span></button>";
      var rows = g.items.map(function (it) { return resultHTML(it.r, it.i, true); }).join("");
      return '<div class="search-timeline-group' + (collapsed ? " is-collapsed" : "") + '">' +
        head + '<div class="search-timeline-items">' + rows + "</div></div>";
    }).join("");
  }

  function renderSearchResults() {
    var listEl = $("#searchResultList");
    if (!listEl) return;
    var countEl = $("#searchCount");
    if (searchState.error) {
      if (countEl) countEl.textContent = "";
      listEl.innerHTML = '<p class="search-empty">' + esc(searchState.error) + "</p>";
      return;
    }
    if (!searchNarrowing()) {
      if (countEl) countEl.textContent = "";
      renderSearchHome();
      return;
    }
    if (searchState.loading && !searchState.results.length) {
      if (countEl) countEl.textContent = "检索中…";
      listEl.innerHTML = '<p class="search-empty">检索中…</p>';
      return;
    }
    if (!searchState.results.length) {
      if (countEl) countEl.textContent = "共 0 条";
      listEl.innerHTML = '<p class="search-empty">没有找到' +
        (searchState.q ? "「" + esc(searchState.q) + "」" : "符合条件的内容") +
        "，换个关键词或放宽筛选试试。</p>";
      return;
    }
    if (countEl) {
      countEl.textContent = "共 " + searchState.total + " 条" +
        (searchState.results.length < searchState.total ? " · 已显示 " + searchState.results.length : "") +
        (searchState.more ? " · 加载中…" : "");
    }
    var body = searchState.view === "timeline"
      ? renderSearchTimeline()
      : searchState.results.map(function (r, i) { return resultHTML(r, i, false); }).join("");
    var more = "";
    if (searchState.results.length < searchState.total) {
      more = '<button type="button" class="search-more" data-more="1"' +
        (searchState.more ? " disabled" : "") + ">" +
        (searchState.more ? "加载中…" : "加载更多（还有 " + (searchState.total - searchState.results.length) + " 条）") +
        "</button>";
    }
    listEl.innerHTML = body + more;
  }

  function renderAiCard() {
    var box = $("#searchAiCard");
    if (!box) return;
    var ai = searchState.ai;
    if (!ai) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    var closeBtn = '<button type="button" class="search-ai-close" data-ai-close="1">关闭</button>';
    var head = '<div class="search-ai-head"><span class="search-ai-badge">AI 生成</span><span>仅供参考' +
      (ai.model ? " · " + esc(ai.model) : "") + "</span>" + closeBtn + "</div>";
    if (ai.loading) {
      box.innerHTML = head + '<div class="search-ai-hint">AI 正在阅读相关日报…</div>';
      return;
    }
    if (ai.error) {
      box.innerHTML = head + '<div class="search-ai-hint">' + esc(ai.error) + "</div>";
      return;
    }
    if (ai.configured === false) {
      box.innerHTML = head + '<div class="search-ai-hint">' +
        esc(ai.hint || "AI 问答尚未配置。") + "</div>";
      return;
    }
    var sources = (ai.sources || []).map(function (s, i) {
      var label = s.source === "weekly" ? (s.weekLabel || s.date) : s.date;
      return '<button type="button" class="search-ai-source" data-ai-source="' + i + '">' +
        "<b>" + (i + 1) + ". " + esc(s.title || "") + "</b>" +
        "<span>" + esc(label || "") + " · " + esc(s.where || s.section || "") + "</span></button>";
    }).join("");
    box.innerHTML = head +
      '<div class="search-ai-answer">' + esc(ai.answer || "") + "</div>" +
      (sources ? '<div class="search-ai-sources">' + sources + "</div>" : "");
  }

  async function executeSearch(mode) {
    var seq = ++searchState.seq;
    var more = mode === "more";
    searchState.error = "";
    if (more) {
      if (searchState.loading || searchState.more) return;
      searchState.more = true;
    } else {
      searchState.results = [];
      searchState.total = 0;
      searchState.loading = true;
      searchState.more = false;
      searchState.ai = null;
      searchState.aiSeq++;
      renderAiCard();
    }
    searchState.showSuggest = false;
    renderSearchResults();
    renderSearchControls();
    try {
      var res = await api.endpoints.search(buildSearchParams(more ? searchState.results.length : 0));
      if (seq !== searchState.seq) return;
      searchState.loading = false;
      searchState.more = false;
      if (res && res.facets) searchState.facets = res.facets;
      searchState.terms = (res && res.terms) || [];
      searchState.total = res && typeof res.total === "number"
        ? res.total : ((res && res.results) || []).length;
      var rows = (res && res.results) || [];
      searchState.results = more ? searchState.results.concat(rows) : rows;
      renderSearchFilters();
      renderSearchControls();
      renderSearchResults();
      renderSearchSuggest();
    } catch (err) {
      if (seq !== searchState.seq) return;
      searchState.loading = false;
      searchState.more = false;
      searchState.error = "搜索暂时不可用，请稍后再试。";
      renderSearchResults();
    }
  }

  function openSearch() {
    closeSidebar(true);
    els.searchModal.hidden = false;
    syncScrollLock();
    searchState.q = (els.searchInput.value || "").trim();
    renderSearchControls();
    renderSearchFilters();
    renderAiCard();
    setTimeout(function () { els.searchInput.focus(); }, 20);
    if (searchState.q || searchNarrowing()) {
      executeSearch("replace");
      return;
    }
    var seq = ++searchState.seq;
    searchState.loading = true;
    renderSearchResults();
    api.endpoints.search(buildSearchParams(0)).then(function (res) {
      if (seq !== searchState.seq) return;
      searchState.loading = false;
      if (res && res.facets) searchState.facets = res.facets;
      renderSearchFilters();
      renderSearchControls();
      renderSearchResults();
    }).catch(function () {
      if (seq !== searchState.seq) return;
      searchState.loading = false;
      renderSearchResults();
    });
  }
  function closeSearch(immediate) {
    if (els.searchModal.hidden) return;
    var q = (els.searchInput.value || "").trim();
    if (q) saveSearchHistory(q);
    els.searchModal.hidden = true;
    searchState.showSuggest = false;
    renderSearchSuggest();
    syncScrollLock();
    if (!immediate) els.btnSearch.focus();
  }
  function onSearchInput() {
    searchState.q = (els.searchInput.value || "").trim();
    searchState.showSuggest = !!searchState.q;
    clearTimeout(searchState.timer);
    searchState.timer = setTimeout(function () {
      if (!searchState.q && !searchNarrowing()) {
        renderSearchResults();
        renderSearchSuggest();
        return;
      }
      executeSearch("replace");
    }, 220);
    renderSearchSuggest();
  }
  function onSearchKeydown(e) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    clearTimeout(searchState.timer);
    searchState.q = (els.searchInput.value || "").trim();
    searchState.showSuggest = false;
    renderSearchSuggest();
    if (searchState.q) saveSearchHistory(searchState.q);
    if (searchState.q || searchNarrowing()) executeSearch("replace");
    else renderSearchResults();
  }
  async function runSearchAsk() {
    var q = (els.searchInput.value || "").trim();
    if (!q) { toast("先输入一个问题"); return; }
    searchState.q = q;
    saveSearchHistory(q);
    var seq = ++searchState.aiSeq;
    searchState.ai = { loading: true, question: q };
    renderAiCard();
    var payload = { question: q };
    if (searchState.scope === "current") {
      var cur = currentReportInfo();
      if (cur) {
        payload.kind = cur.kind;
        payload.date = cur.date;
      }
    }
    try {
      var res = await api.endpoints.ask(payload);
      if (seq !== searchState.aiSeq) return;
      searchState.ai = Object.assign({ loading: false, question: q }, res || {});
    } catch (err) {
      if (seq !== searchState.aiSeq) return;
      searchState.ai = { loading: false, question: q, error: err.message || "AI 问答失败" };
    }
    renderAiCard();
  }
  async function toggleSearchFavorite(index) {
    var r = searchState.results[index];
    if (!r || !r.itemId) return;
    var next = !r.favorite;
    try {
      await api.endpoints.setFavorite({
        kind: r.source || "daily", date: r.date, itemId: r.itemId, favorite: next
      });
      r.favorite = next;
      renderSearchResults();
      toast(next ? "已收藏" : "已取消收藏");
    } catch (err) {
      toast(err.message || "操作失败");
    }
  }
  function onSearchControlClick(e) {
    var scopeBtn = e.target.closest("#searchScope [data-scope]");
    if (scopeBtn) {
      var scope = scopeBtn.getAttribute("data-scope");
      if (searchState.scope !== scope) {
        searchState.scope = scope;
        executeSearch("replace");
      }
      renderSearchControls();
      return;
    }
    if (e.target.closest("#searchFilterToggle")) {
      searchState.filtersOpen = !searchState.filtersOpen;
      renderSearchControls();
      return;
    }
    if (e.target.closest("#searchAskBtn")) { runSearchAsk(); return; }
    var sug = e.target.closest("#searchSuggest [data-suggest]");
    if (sug) {
      var val = sug.getAttribute("data-suggest");
      els.searchInput.value = val;
      searchState.q = val;
      searchState.showSuggest = false;
      saveSearchHistory(val);
      renderSearchSuggest();
      executeSearch("replace");
      return;
    }
    var secBtn = e.target.closest("#sfSections [data-section]");
    if (secBtn) {
      var sec = secBtn.getAttribute("data-section");
      var secIdx = searchState.sections.indexOf(sec);
      if (secIdx >= 0) searchState.sections.splice(secIdx, 1);
      else searchState.sections = [sec];
      executeSearch("replace");
      return;
    }
    var tagBtn = e.target.closest("#sfTags [data-tag]");
    if (tagBtn) {
      var tag = tagBtn.getAttribute("data-tag");
      var tagIdx = searchState.tags.indexOf(tag);
      if (tagIdx >= 0) searchState.tags.splice(tagIdx, 1);
      else searchState.tags.push(tag);
      executeSearch("replace");
      return;
    }
    var rangeBtn = e.target.closest("#sfDates [data-range]");
    if (rangeBtn) {
      searchState.range = rangeBtn.getAttribute("data-range") || "";
      if (searchState.range !== "custom") {
        searchState.from = "";
        searchState.to = "";
        executeSearch("replace");
      } else {
        renderSearchFilters();
      }
      return;
    }
    var stateBtn = e.target.closest("#sfStates [data-toggle]");
    if (stateBtn) {
      var key = stateBtn.getAttribute("data-toggle");
      if (key === "unread") searchState.unread = !searchState.unread;
      else searchState.favorite = !searchState.favorite;
      executeSearch("replace");
      return;
    }
    var sortBtn = e.target.closest("#sfSort [data-sort]");
    if (sortBtn) {
      var sort = sortBtn.getAttribute("data-sort");
      if (searchState.sort !== sort) {
        searchState.sort = sort;
        executeSearch("replace");
      }
      return;
    }
    var viewBtn = e.target.closest("#searchView [data-view]");
    if (viewBtn) {
      var view = viewBtn.getAttribute("data-view");
      if (searchState.view !== view) {
        searchState.view = view;
        searchState.collapsed = {};
        renderSearchControls();
        renderSearchResults();
      }
    }
  }
  function onSearchResultsClick(e) {
    var more = e.target.closest("[data-more]");
    if (more) { executeSearch("more"); return; }
    var fav = e.target.closest("[data-fav]");
    if (fav) {
      e.preventDefault();
      e.stopPropagation();
      toggleSearchFavorite(Number(fav.getAttribute("data-fav")));
      return;
    }
    var tl = e.target.closest("[data-timeline]");
    if (tl) {
      var d = tl.getAttribute("data-timeline");
      searchState.collapsed[d] = !searchState.collapsed[d];
      renderSearchResults();
      return;
    }
    var aiSrc = e.target.closest("[data-ai-source]");
    if (aiSrc) {
      var srcs = (searchState.ai && searchState.ai.sources) || [];
      var src = srcs[Number(aiSrc.getAttribute("data-ai-source"))];
      if (src) navigateToResult(src);
      return;
    }
    if (e.target.closest("[data-ai-close]")) {
      searchState.ai = null;
      searchState.aiSeq++;
      renderAiCard();
      return;
    }
    var hist = e.target.closest("[data-history]");
    if (hist) {
      var h = hist.getAttribute("data-history");
      els.searchInput.value = h;
      searchState.q = h;
      executeSearch("replace");
      return;
    }
    if (e.target.closest(".search-history-clear")) {
      clearSearchHistory();
      renderSearchHome();
      return;
    }
    var quick = e.target.closest("[data-quicktag]");
    if (quick) {
      searchState.tags = [quick.getAttribute("data-quicktag")];
      els.searchInput.value = "";
      searchState.q = "";
      executeSearch("replace");
      return;
    }
    var btn = e.target.closest(".search-result");
    if (btn) {
      var item = searchState.results[Number(btn.getAttribute("data-index"))];
      if (item) navigateToResult(item);
    }
  }
  function bindSearchEvents() {
    els.searchInput.addEventListener("input", onSearchInput);
    els.searchInput.addEventListener("keydown", onSearchKeydown);
    var panel = els.searchModal.querySelector(".search-panel");
    if (panel) panel.addEventListener("click", onSearchControlClick);
    els.searchResults.addEventListener("click", onSearchResultsClick);
    var fromEl = $("#sfFrom");
    var toEl = $("#sfTo");
    function onRangeInput() {
      searchState.range = "custom";
      searchState.from = fromEl ? fromEl.value : "";
      searchState.to = toEl ? toEl.value : "";
      if (searchState.from || searchState.to) executeSearch("replace");
    }
    if (fromEl) fromEl.addEventListener("change", onRangeInput);
    if (toEl) toEl.addEventListener("change", onRangeInput);
  }
  function navigateToResult(r) {
    saveSearchHistory((els.searchInput.value || "").trim());
    state.jumpTerms = (searchState.terms || []).slice();
    closeSearch();
    var weekly = r.source === "weekly";
    var same = weekly
      ? (state.route.view === "weekly" && state.weekly && state.weekly.date === r.date)
      : (state.route.view === "report" && state.report && state.report.date === r.date);
    if (same) {
      jumpTo(r);
      return;
    }
    state.pendingJump = r;
    location.hash = (weekly ? "#/weekly/" : "#/date/") + r.date;
  }
  var searchHitTimer = 0;
  function clearJumpHighlight() {
    clearTimeout(searchHitTimer);
    $$(".markdown .search-hit").forEach(function (el) { el.classList.remove("search-hit"); });
    $$(".markdown mark.search-term").forEach(function (mark) {
      var parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
      parent.normalize();
    });
  }
  function markSearchTerms(root, terms) {
    if (!root || !terms || !terms.length) return;
    var list = terms.filter(function (t) { return t; }).slice()
      .sort(function (a, b) { return b.length - a.length; });
    if (!list.length) return;
    var pattern = new RegExp(list.map(escapeRegExp).join("|"), "gi");
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) {
      var parent = node.parentNode;
      if (!parent || !node.nodeValue) continue;
      if (parent.nodeType === 1 && parent.closest("button, .item-actions, .item-tags, .tag-form, script, style")) continue;
      pattern.lastIndex = 0;
      if (!pattern.test(node.nodeValue)) continue;
      nodes.push(node);
    }
    nodes.forEach(function (textNode) {
      var text = textNode.nodeValue;
      var frag = document.createDocumentFragment();
      var last = 0;
      var m;
      pattern.lastIndex = 0;
      while ((m = pattern.exec(text))) {
        if (!m[0]) { pattern.lastIndex++; continue; }
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        var mark = document.createElement("mark");
        mark.className = "search-term";
        mark.textContent = m[0];
        frag.appendChild(mark);
        last = m.index + m[0].length;
      }
      if (last === 0) return;
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      textNode.parentNode.replaceChild(frag, textNode);
    });
  }
  function applyJumpHighlight(target, terms) {
    if (!target) return;
    clearJumpHighlight();
    target.classList.remove("search-hit");
    void target.offsetWidth;
    target.classList.add("search-hit");
    markSearchTerms(target, terms || []);
    searchHitTimer = setTimeout(clearJumpHighlight, 2800);
  }
  function jumpTo(r) {
    var target = null;
    if (r.itemId) {
      var byId = document.getElementById("item-" + r.itemId);
      if (!byId) {
        var nodes = $$(".markdown [data-item-id]");
        for (var k = 0; k < nodes.length; k++) {
          if (nodes[k].getAttribute("data-item-id") === r.itemId) { byId = nodes[k]; break; }
        }
      }
      if (byId) target = byId.closest(".item-block") || byId;
    }
    if (!target) {
      if (r.kind === "highlights") {
        target = $(".markdown h2");
      } else {
        var wanted = norm(r.title);
        var headings = $$(".markdown h3");
        for (var i = 0; i < headings.length; i++) {
          var text = norm(headings[i].textContent);
          if (text.replace(/^\d+\./, "") === wanted || text.indexOf(wanted) >= 0) {
            target = headings[i];
            break;
          }
        }
        if (!target) {
          var lis = $$(".markdown ol li, .markdown ul li, .markdown a");
          for (var j = 0; j < lis.length; j++) {
            if (norm(lis[j].textContent).indexOf(wanted) >= 0) { target = lis[j]; break; }
          }
        }
      }
    }
    if (!target) return;
    var block = target.closest(".item-block") || target;
    block.scrollIntoView({ behavior: "smooth", block: "start" });
    var terms = state.jumpTerms || [];
    state.jumpTerms = null;
    applyJumpHighlight(block, terms);
  }
  // 分享深链落地：按条目 id 找锚点；老数据没有 id 时退回 item-block。
  function jumpToItemId(itemId, smooth) {
    if (!itemId) return false;
    var el = document.getElementById("item-" + itemId);
    if (!el) {
      var nodes = $$(".markdown [data-item-id]");
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute("data-item-id") === itemId) {
          el = nodes[i].closest(".item-block") || nodes[i];
          break;
        }
      }
    }
    if (!el) return false;
    el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    var target = el.closest(".item-block") || el;
    var terms = state.jumpTerms || [];
    state.jumpTerms = null;
    applyJumpHighlight(target, terms);
    return true;
  }

  /* ------------------------------------------------------------ misc */
  var toastTimer = 0;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove("show"); }, 2000);
  }
  function shareCurrent() {
    // 文末「复制链接」始终复制本期链接；条目深链由每条右侧的分享按钮负责。
    var hash = (location.hash || "#/").replace(/\/item\/[^/]+$/, "");
    var base = publicBase().replace(/\/+$/, "");
    if (base) copyText(base + "/" + hash, "已复制公开链接");
    else copyText(location.origin + location.pathname + hash, "链接已复制");
  }

  // 单条分享：日期 + 条目 id 组成的深链，静态站与本地服务都指向 GitHub Pages。
  function shareItem(row) {
    var itemId = row && row.dataset ? row.dataset.itemId : "";
    var doc = currentDoc();
    if (!itemId || !doc || !doc.date) {
      toast("页面状态已变化，请刷新后重试");
      return;
    }
    var base = publicBase().replace(/\/+$/, "");
    var hash = itemHash(currentKind(), doc.date, itemId);
    var target = base ? base + "/" + hash : location.href.replace(/#.*$/, "") + hash;
    copyText(target, "已复制本条分享链接");
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, function () { fallbackCopy(text, okMsg); });
    } else {
      fallbackCopy(text, okMsg);
    }
  }

  function fallbackCopy(text, okMsg) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast(okMsg); }
    catch (e) { toast("复制失败，请手动复制地址栏"); }
    document.body.removeChild(ta);
  }

  function onKey(e) {
    var tag = (e.target && e.target.tagName || "").toLowerCase();
    var typing = tag === "input" || tag === "textarea" || (e.target && e.target.isContentEditable);
    if (e.key === "Escape") {
      var displaySheet = $("#displaySheet");
      if (displaySheet && !displaySheet.hidden) { displaySheetWidget.close(); return; }
      var sheet = $("#tagFilterSheet");
      if (sheet && !sheet.hidden) { tagFilterWidget.close(); return; }
      if (!els.searchModal.hidden) { closeSearch(); return; }
      if (els.layout.classList.contains("sidebar-open")) { closeSidebar(); return; }
    }
    if (typing) return;
    if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
      e.preventDefault();
      openSearch();
      return;
    }
    var weekly = state.route.view === "weekly";
    var doc = weekly ? state.weekly : (state.route.view === "report" ? state.report : null);
    if (!doc) return;
    var base = weekly ? "#/weekly/" : "#/date/";
    if (e.key === "ArrowLeft" && doc.olderDate) {
      location.hash = base + doc.olderDate;
    } else if (e.key === "ArrowRight" && doc.newerDate) {
      location.hash = base + doc.newerDate;
    }
  }

  function onScroll() {
    updateProgress();
    clearTimeout(state.scrollTimer);
    state.scrollTimer = setTimeout(saveReadingPosition, 350);
  }

  /* ------------------------------------------------------------ init */
  function bind() {
    els.main.addEventListener("click", onMainClick);
    els.main.addEventListener("input", onMainInput);
    els.main.addEventListener("keydown", onMainKeydown);
    els.btnSidebar.addEventListener("click", toggleSidebar);
    els.backdrop.addEventListener("click", function () { closeSidebar(); });
    var keepSidebarOnTab = function () {
      if (isMobile() && location.hash !== this.getAttribute("href")) state.keepSidebarOpen = true;
    };
    if (els.tabDaily) els.tabDaily.addEventListener("click", keepSidebarOnTab);
    if (els.tabWeekly) els.tabWeekly.addEventListener("click", keepSidebarOnTab);
    els.btnSearch.addEventListener("click", openSearch);
    els.btnTheme.addEventListener("click", toggleTheme);
    displaySheetWidget.attach();
    var alignSeg = $("#alignSeg");
    if (alignSeg) {
      alignSeg.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-align]");
        if (!btn) return;
        setActionsAlign(btn.getAttribute("data-align") === "left" ? "left" : "right");
      });
    }
    els.btnRefresh.addEventListener("click", refreshAll);
    els.issueList.addEventListener("click", function (e) {
      var a = e.target.closest(".issue-item");
      if (a && isMobile()) closeSidebar(true);
    });
    els.sidebarFilter.addEventListener("input", function () {
      state.filter = els.sidebarFilter.value;
      els.sidebarFilterClear.hidden = !state.filter;
      renderIssueList();
    });
    els.sidebarFilterClear.addEventListener("click", function () {
      els.sidebarFilter.value = "";
      state.filter = "";
      els.sidebarFilterClear.hidden = true;
      renderIssueList();
      els.sidebarFilter.focus();
    });
    bindSearchEvents();
    $$("[data-close-search]").forEach(function (el) {
      el.addEventListener("click", function () { closeSearch(); });
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    sidebarGestures.attach();
    window.addEventListener("resize", function () {
      if (!isMobile()) {
        closeSidebar(true);
        els.btnSidebar.setAttribute("aria-expanded",
          els.layout.classList.contains("sidebar-collapsed") ? "false" : "true");
      } else if (els.layout.classList.contains("sidebar-open")) {
        els.btnSidebar.setAttribute("aria-expanded", "true");
      }
    });
    window.addEventListener("hashchange", route);
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      if (state.route.view === "report" && state.report) renderDateChip(state.report.date);
      var tasks = [];
      if (Date.now() - state.reportsAt > LIST_TTL) tasks.push(reports.list("daily", true));
      if (Date.now() - state.weekliesAt > LIST_TTL) tasks.push(reports.list("weekly", true));
      if (tasks.length) Promise.all(tasks).then(renderIssueList).catch(function () {});
    });
  }

  function init() {
    els.layout = $("#layout");
    els.main = $("#main");
    els.context = $("#topbarContext");
    els.btnSidebar = $("#btnSidebar");
    els.btnSearch = $("#btnSearch");
    els.btnTheme = $("#btnTheme");
    els.btnDisplay = $("#btnDisplay");
    els.btnRefresh = $("#btnRefresh");
    els.sidebarFilter = $("#sidebarFilter");
    els.sidebarFilterClear = $("#sidebarFilterClear");
    els.issueList = $("#issueList");
    els.sidebarTitle = $("#sidebarTitle");
    els.sidebarCount = $("#sidebarCount");
    els.sidebarStatus = $("#sidebarStatus");
    els.tabDaily = $("#tabDaily");
    els.tabWeekly = $("#tabWeekly");
    els.backdrop = $("#backdrop");
    els.searchModal = $("#searchModal");
    els.searchInput = $("#searchInput");
    els.searchResults = $("#searchResults");
    els.toast = $("#toast");
    els.readingProgress = $("#readingProgress");
    els.dateChip = $("#topbarDate");

    initTheme();
    initActionsAlign();
    loadTagFilter();
    var sidebarLinks = ['<a href="#/archive">全部日报</a>', '<a href="#/weeklies">全部周报</a>'];
    if (api.can("tag-manage")) sidebarLinks.push('<a href="#/tags">标签</a>');
    if (api.can("favorites")) sidebarLinks.push('<a href="#/favorites">收藏</a>');
    if (api.can("feedback-page")) sidebarLinks.push('<a href="#/feedback">反馈</a>');
    sidebarLinks.push('<a href="#/about">关于</a>');
    var links = $(".sidebar-links");
    if (links) links.innerHTML = sidebarLinks.join('<span aria-hidden="true">·</span>');
    if (!api.can("live-content")) {
      document.documentElement.classList.add("static-site");
    }
    initSidebarState();
    bind();
    onScroll();
    route();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
