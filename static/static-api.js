/*
 * 只读静态站点的 capability adapter。
 *
 * 仅在 GitHub Pages 构建产物里加载（先于 app.js）：不再改写 window.fetch，
 * 而是向 app.js 的 api-client 注册 window.AI_REPORT3_STATIC_ADAPTER。
 * - capabilities 声明静态站支持哪些界面能力（缺的能力由前端隐藏/禁用写操作）；
 * - 方法名与 api-client 的 endpoints 一一对应，内部只做“接口 → 静态文件”的映射；
 *   搜索规则（多关键词 / 精确短语 / 排除词 / 筛选 / 排序 / 分页 / 摘要）与
 *   server.py + search_engine.py 保持一致；
 * - 不支持的操作明确返回 code = "unsupported" 的错误，不再落到 unknown api。
 * “已读/未读”落在当前浏览器的 localStorage。
 */
(function () {
  "use strict";
  if (window.__AI_REPORT3_STATIC_API__) return;
  window.__AI_REPORT3_STATIC_API__ = true;

  var script = document.currentScript;
  var BASE = script && script.src
    ? script.src.replace(/static\/static-api\.js(?:\?[^#]*)?(?:#.*)?$/, "")
    : "";
  var READ_KEY = "ai-report3-static-read-v1";
  var nativeFetch = window.fetch.bind(window);
  var searchIndex = null;

  function apiUrl(path) {
    return new URL(path.replace(/^\//, ""), BASE).toString();
  }

  function fail(status, message, code) {
    var err = new Error(message || "请求失败");
    err.status = status;
    err.code = code || (status === 404 ? "not_found" : "");
    if (status === 404) err.notFound = true;
    return err;
  }

  function unsupported() {
    return Promise.reject(fail(501, "只读站点不支持此操作", "unsupported"));
  }

  // 静态文件缺失时返回 null，由调用方转成对应错误。
  function fetchJson(path) {
    return nativeFetch(apiUrl(path), { cache: "no-cache" }).then(function (res) {
      if (!res.ok) return null;
      return res.json();
    });
  }

  function readState() {
    try {
      var raw = localStorage.getItem(READ_KEY);
      var data = raw ? JSON.parse(raw) : {};
      return {
        daily: (data && data.daily) || {},
        weekly: (data && data.weekly) || {}
      };
    } catch (e) {
      return { daily: {}, weekly: {} };
    }
  }

  function saveRead(kind, date, read) {
    if (!date) return;
    var data = readState();
    if (read) data[kind][date] = true;
    else delete data[kind][date];
    try { localStorage.setItem(READ_KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
  }

  function overlayList(payload, kind, key) {
    if (!payload) return [];
    var marks = readState()[kind];
    return (payload[key] || []).map(function (item) {
      var row = {};
      for (var f in item) {
        if (Object.prototype.hasOwnProperty.call(item, f)) row[f] = item[f];
      }
      row.read = !!marks[item.date];
      return row;
    });
  }

  function overlayReport(payload, kind, date) {
    if (!payload || !payload.report) return null;
    var report = {};
    for (var f in payload.report) {
      if (Object.prototype.hasOwnProperty.call(payload.report, f)) report[f] = payload.report[f];
    }
    report.read = !!readState()[kind][date];
    return report;
  }

  function loadIndex() {
    if (searchIndex) return Promise.resolve(searchIndex);
    return fetchJson("api/search-index.json").then(function (data) {
      searchIndex = (data && Array.isArray(data.entries)) ? data.entries : [];
      return searchIndex;
    });
  }

  /* ------------------------------------------------------ search engine */
  var SECTION_LABELS = {
    domestic: "国内动态",
    international: "国外动态",
    hotspots: "热点",
    headlines: "重磅",
    trends: "趋势/主线",
    watchlist: "下周关注",
    highlights: "速览",
    sources: "信息源"
  };
  var SECTION_ORDER = [
    "domestic", "international", "hotspots", "headlines",
    "trends", "watchlist", "highlights", "sources"
  ];

  function dedupe(items) {
    var seen = {};
    var out = [];
    (items || []).forEach(function (item) {
      if (item && !seen[item]) {
        seen[item] = true;
        out.push(item);
      }
    });
    return out;
  }

  function parseQuery(raw) {
    var text = String(raw || "");
    var positive = [];
    var exclude = [];
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = text[i];
      if (/\s/.test(ch)) { i++; continue; }
      var neg = false;
      if (ch === "-" && i + 1 < n && !/\s/.test(text[i + 1])) {
        neg = true;
        i++;
        ch = text[i];
      }
      if (ch === '"' || ch === "\u201c" || ch === "\u201d") {
        var close = ch === '"' ? '"' : "\u201d";
        var j = text.indexOf(close, i + 1);
        if (j < 0) j = n;
        var val = text.slice(i + 1, j).trim();
        i = j < n ? j + 1 : n;
        if (val) (neg ? exclude : positive).push(val);
        continue;
      }
      var k = i;
      while (k < n && !/\s/.test(text[k]) && text[k] !== '"' &&
             text[k] !== "\u201c" && text[k] !== "\u201d") {
        k++;
      }
      var word = text.slice(i, k).trim();
      i = k;
      if (word) (neg ? exclude : positive).push(word);
    }
    return { terms: dedupe(positive), exclude: dedupe(exclude) };
  }

  function matchRecord(rec, parsed) {
    var terms = (parsed.terms || []).map(function (t) { return t.toLowerCase(); });
    if (!terms.length) return null;
    var tags = (rec.tags || []).map(function (t) { return String(t).toLowerCase(); });
    var hay = (String(rec.plain || "") + " " + tags.join(" ")).toLowerCase();
    var excludes = parsed.exclude || [];
    for (var e = 0; e < excludes.length; e++) {
      var ex = excludes[e].toLowerCase();
      if (ex && hay.indexOf(ex) >= 0) return null;
    }
    var title = String(rec.title || "").toLowerCase();
    var score = 0;
    var hits = 0;
    for (var t = 0; t < terms.length; t++) {
      var term = terms[t];
      var cnt = 0;
      var at = hay.indexOf(term);
      while (at >= 0) { cnt++; at = hay.indexOf(term, at + term.length); }
      if (cnt <= 0) return null;
      hits += cnt;
      if (title.indexOf(term) >= 0) score += 10;
      if (tags.some(function (tag) { return tag.indexOf(term) >= 0; })) score += 5;
      score += Math.min(cnt, 3);
    }
    return { score: score, hits: hits };
  }

  function makeSnippet(rec, terms) {
    if (rec.kind === "source") return String(rec.domain || rec.url || "");
    var plain = String(rec.plain || "");
    var body = plain;
    var title = String(rec.title || "");
    if (title && body.indexOf(title) === 0) {
      body = body.slice(title.length).replace(/^[\s\u3000：:，,。；;、]+/, "");
    }
    var lowTerms = (terms || []).filter(Boolean).map(function (t) { return t.toLowerCase(); });
    if (!lowTerms.length) {
      return body.length > 160 ? body.slice(0, 160) + "…" : body;
    }
    var lowBody = body.toLowerCase();
    var positions = [];
    lowTerms.forEach(function (t) {
      var pos = lowBody.indexOf(t);
      if (pos >= 0) positions.push({ term: t, pos: pos, len: t.length });
    });
    if (!positions.length) {
      return body.length > 160 ? body.slice(0, 160) + "…" : body;
    }
    var best = null;
    positions.forEach(function (item) {
      var start = Math.max(0, item.pos - 36);
      var end = Math.min(body.length, item.pos + item.len + 84);
      var seg = lowBody.slice(start, end);
      var cov = 0;
      positions.forEach(function (other) { if (seg.indexOf(other.term) >= 0) cov++; });
      if (!best || cov > best.cov || (cov === best.cov && item.pos < best.pos)) {
        best = { cov: cov, pos: item.pos, start: start, end: end };
      }
    });
    return (best.start > 0 ? "…" : "") + body.slice(best.start, best.end) +
      (best.end < body.length ? "…" : "");
  }

  function buildFacets(records) {
    var sectionMap = {};
    var tagCount = {};
    var sourceCount = {};
    records.forEach(function (rec) {
      var sk = String(rec.sectionKind || "");
      if (sk && !sectionMap[sk]) sectionMap[sk] = SECTION_LABELS[sk] || String(rec.section || sk);
      (rec.tags || []).forEach(function (tag) {
        if (tag) tagCount[tag] = (tagCount[tag] || 0) + 1;
      });
      if (rec.kind === "source") {
        var title = String(rec.title || "");
        var name = title.split(/[：:]/)[0].trim();
        if (name && name.length <= 30) sourceCount[name] = (sourceCount[name] || 0) + 1;
      }
    });
    var sections = Object.keys(sectionMap).map(function (key) {
      return { value: key, label: sectionMap[key] };
    }).sort(function (a, b) {
      var ai = SECTION_ORDER.indexOf(a.value);
      var bi = SECTION_ORDER.indexOf(b.value);
      ai = ai < 0 ? 99 : ai;
      bi = bi < 0 ? 99 : bi;
      if (ai !== bi) return ai - bi;
      return a.label < b.label ? -1 : (a.label > b.label ? 1 : 0);
    });
    var tags = Object.keys(tagCount).sort(function (a, b) {
      if (tagCount[a] !== tagCount[b]) return tagCount[b] - tagCount[a];
      return a < b ? -1 : (a > b ? 1 : 0);
    });
    var sourceNames = Object.keys(sourceCount).sort(function (a, b) {
      if (sourceCount[a] !== sourceCount[b]) return sourceCount[b] - sourceCount[a];
      return a < b ? -1 : (a > b ? 1 : 0);
    }).slice(0, 30);
    return { sections: sections, tags: tags, sourceNames: sourceNames };
  }

  function splitList(raw) {
    if (Array.isArray(raw)) return raw;
    return String(raw || "").split(",").map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function flag(raw) {
    return String(raw || "").trim().toLowerCase() === "1" ||
      String(raw || "").trim().toLowerCase() === "true";
  }

  function runSearch(entries, params) {
    params = params || {};
    var marks = readState();
    var records = (entries || []).map(function (entry) {
      var row = {};
      for (var field in entry) {
        if (Object.prototype.hasOwnProperty.call(entry, field)) row[field] = entry[field];
      }
      var kind = row.source === "weekly" ? "weekly" : "daily";
      row.read = !!marks[kind][row.date];
      row.favorite = false;
      return row;
    });
    var facets = buildFacets(records);
    var q = String(params.q || "");
    var scope = params.scope === "daily" || params.scope === "weekly" ? params.scope : "all";
    if (params.scope === undefined || params.scope === "") scope = "daily";
    var sections = splitList(params.section);
    var tags = splitList(params.tags);
    var dateFrom = String(params.from || "");
    var dateTo = String(params.to || "");
    var favorite = flag(params.favorite);
    var unread = flag(params.unread);
    var sort = params.sort === "relevance" ? "relevance" : "date";
    var limit = parseInt(params.limit, 10);
    if (!isFinite(limit)) limit = 40;
    limit = Math.max(1, Math.min(limit, 100));
    var offset = parseInt(params.offset, 10);
    if (!isFinite(offset)) offset = 0;
    offset = Math.max(0, offset);
    var parsed = parseQuery(q);
    var terms = parsed.terms;
    var narrowing = !!(terms.length || sections.length || tags.length ||
      dateFrom || dateTo || favorite || unread);
    var matched = [];
    if (narrowing) {
      records.forEach(function (rec) {
        if (scope !== "all" && rec.source !== scope) return;
        if (sections.length && sections.indexOf(String(rec.sectionKind || "")) < 0) return;
        var dateStr = String(rec.date || "");
        if (dateFrom && dateStr < dateFrom) return;
        if (dateTo && dateStr > dateTo) return;
        if (tags.length) {
          var recTags = rec.tags || [];
          for (var t = 0; t < tags.length; t++) {
            if (recTags.indexOf(tags[t]) < 0) return;
          }
        }
        if (favorite && !rec.favorite) return;
        if (unread && rec.read) return;
        var outcome = null;
        if (terms.length) {
          outcome = matchRecord(rec, parsed);
          if (!outcome) return;
        }
        matched.push({
          rec: rec,
          score: outcome ? outcome.score : 0,
          hits: outcome ? outcome.hits : 0
        });
      });
    }
    matched.sort(function (a, b) {
      if (sort === "relevance" && a.score !== b.score) return b.score - a.score;
      var ad = String(a.rec.date || "");
      var bd = String(b.rec.date || "");
      if (ad !== bd) return ad < bd ? 1 : -1;
      var aw = a.rec.source === "weekly" ? 1 : 0;
      var bw = b.rec.source === "weekly" ? 1 : 0;
      return bw - aw;
    });
    var total = matched.length;
    var page = matched.slice(offset, offset + limit);
    var results = page.map(function (row) {
      var out = {};
      for (var field in row.rec) {
        if (Object.prototype.hasOwnProperty.call(row.rec, field)) out[field] = row.rec[field];
      }
      out.snippet = makeSnippet(row.rec, terms);
      out.hits = row.hits;
      if (sort === "relevance") out.score = row.score;
      return out;
    });
    return {
      ok: true,
      q: q,
      scope: scope,
      count: results.length,
      total: total,
      offset: offset,
      limit: limit,
      sort: sort,
      results: results,
      terms: terms,
      exclude: parsed.exclude,
      facets: facets,
      filters: {
        sections: sections, tags: tags, from: dateFrom, to: dateTo,
        favorite: favorite, unread: unread
      }
    };
  }

  /* ------------------------------------------------------ endpoint methods */

  function listReports() {
    return fetchJson("api/reports.json").then(function (data) {
      if (!data) throw fail(500, "数据未发布");
      return overlayList(data, "daily", "reports");
    });
  }

  function listWeeklies() {
    return fetchJson("api/weeklies.json").then(function (data) {
      if (!data) throw fail(500, "数据未发布");
      return overlayList(data, "weekly", "weeklies");
    });
  }

  function loadIssue(dir, kind, date, missingMessage) {
    if (!date) return Promise.reject(fail(404, missingMessage));
    return fetchJson("api/" + dir + "/" + encodeURIComponent(date) + ".json").then(function (data) {
      if (!data) throw fail(404, missingMessage);
      return overlayReport(data, kind, date);
    });
  }

  function getReport(date) {
    return loadIssue("report", "daily", date, "没有这一期日报");
  }

  function getWeekly(date) {
    return loadIssue("weekly", "weekly", date, "没有这一期周报");
  }

  function getTags() {
    return fetchJson("api/tags.json").then(function (data) {
      if (!data) throw fail(500, "标签数据未发布");
      return data;
    });
  }

  function setRead(payload) {
    payload = payload || {};
    var kind = payload.kind === "weekly" ? "weekly" : "daily";
    if (!payload.date) return Promise.reject(fail(400, "缺少日期"));
    var read = payload.read === true;
    saveRead(kind, payload.date, read);
    return Promise.resolve({ ok: true, date: payload.date, read: read });
  }

  function searchEndpoint(params) {
    return loadIndex().then(function (entries) {
      return runSearch(entries, params || {});
    });
  }

  window.AI_REPORT3_STATIC_ADAPTER = {
    capabilities: {
      "live-content": false,
      "read-state": false,
      "item-feedback": false,
      "favorites": false,
      "suggestions": false,
      "tag-edit": false,
      "tag-manage": false,
      "feedback-page": false,
      "feedback-delete": false,
      "generation": false,
      "ai-qa": false
    },
    listReports: listReports,
    listWeeklies: listWeeklies,
    getReport: getReport,
    getWeekly: getWeekly,
    getTags: getTags,
    setRead: setRead,
    search: searchEndpoint,
    ask: unsupported,
    addFeedback: unsupported,
    deleteFeedback: unsupported,
    setFavorite: unsupported,
    getFavorites: unsupported,
    tagAction: unsupported,
    saveItemTags: unsupported,
    getFeedbackSummary: unsupported,
    getGeneration: unsupported
  };
})();
