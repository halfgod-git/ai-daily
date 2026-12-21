/*
 * 只读静态站点的 capability adapter。
 *
 * 仅在 GitHub Pages 构建产物里加载（先于 app.js）：不再改写 window.fetch，
 * 而是向 app.js 的 api-client 注册 window.AI_REPORT3_STATIC_ADAPTER。
 * - capabilities 声明静态站支持哪些界面能力（缺的能力由前端隐藏/禁用写操作）；
 * - 方法名与 api-client 的 endpoints 一一对应，内部只做“接口 → 静态文件”的映射；
 *   不复制 server.py 的路由分发与搜索摘要窗口；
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

  // 摘要是展示层策略：直接使用构建产物里的 snippet（若将来发布脚本写入），
  // 否则用条目自带的 plain，不在静态适配层复制 server.py 的摘要截取窗口。
  function search(entries, query, scope) {
    var needle = String(query || "").trim().toLowerCase();
    if (!needle) return [];
    var out = [];
    (entries || []).forEach(function (entry) {
      if (scope === "daily" && entry.source !== "daily") return;
      if (scope === "weekly" && entry.source !== "weekly") return;
      var plain = entry.plain || "";
      if (plain.toLowerCase().indexOf(needle) < 0) return;
      out.push({
        date: entry.date,
        weekday: entry.weekday,
        kind: entry.kind,
        title: entry.title,
        where: entry.where,
        snippet: entry.snippet || plain,
        source: entry.source,
        weekLabel: entry.weekLabel || ""
      });
    });
    out.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      var aw = a.source === "weekly" ? 1 : 0;
      var bw = b.source === "weekly" ? 1 : 0;
      return bw - aw;
    });
    return out.slice(0, 40);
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

  function searchEndpoint(query, scope) {
    return loadIndex().then(function (entries) {
      return search(entries, query, scope || "daily");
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
      "generation": false
    },
    listReports: listReports,
    listWeeklies: listWeeklies,
    getReport: getReport,
    getWeekly: getWeekly,
    getTags: getTags,
    setRead: setRead,
    search: searchEndpoint,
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
