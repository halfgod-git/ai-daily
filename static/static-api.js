/*
 * 只读静态站点的 API 适配层。
 *
 * 仅在 GitHub Pages 构建产物里加载：把前端发出的 /api/* 请求映射为同目录下的
 * JSON 文件，并让“已读/未读”落在当前浏览器的 localStorage。本文件不参与本机
 * 服务端模式，静态模式由构建产物里的 window.AI_REPORT3_STATIC 标记。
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

  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  // 静态文件缺失时返回 null，由调用方转成 404。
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

  function isRead(kind, date) {
    return !!readState()[kind][date];
  }

  function overlayList(payload, kind, key) {
    if (!payload) return payload;
    var marks = readState()[kind];
    var copy = {};
    for (var k in payload) {
      if (Object.prototype.hasOwnProperty.call(payload, k)) copy[k] = payload[k];
    }
    copy[key] = (payload[key] || []).map(function (item) {
      var row = {};
      for (var f in item) {
        if (Object.prototype.hasOwnProperty.call(item, f)) row[f] = item[f];
      }
      row.read = !!marks[item.date];
      return row;
    });
    if (copy.latest) {
      copy.latest = {};
      for (var lf in payload.latest) {
        if (Object.prototype.hasOwnProperty.call(payload.latest, lf)) copy.latest[lf] = payload.latest[lf];
      }
      copy.latest.read = !!marks[payload.latest.date];
    }
    return copy;
  }

  function overlayReport(payload, kind, date) {
    if (!payload || !payload.report) return payload;
    var report = {};
    for (var f in payload.report) {
      if (Object.prototype.hasOwnProperty.call(payload.report, f)) report[f] = payload.report[f];
    }
    report.read = isRead(kind, date);
    payload.report = report;
    return payload;
  }

  function loadIndex() {
    if (searchIndex) return Promise.resolve(searchIndex);
    return fetchJson("api/search-index.json").then(function (data) {
      searchIndex = data || { entries: [] };
      return searchIndex;
    });
  }

  function search(entries, query, scope) {
    var needle = String(query || "").trim().toLowerCase();
    if (!needle) return [];
    var out = [];
    (entries || []).forEach(function (entry) {
      if (scope === "daily" && entry.source !== "daily") return;
      if (scope === "weekly" && entry.source !== "weekly") return;
      var plain = entry.plain || "";
      var pos = plain.toLowerCase().indexOf(needle);
      if (pos < 0) return;
      var body = plain;
      var title = entry.title || "";
      if (title && body.indexOf(title) === 0) {
        body = body.slice(title.length).replace(/^[\s：:，,。；;、]+/, "");
        pos = Math.max(0, pos - (plain.length - body.length));
      }
      var start = Math.max(0, pos - 36);
      var end = Math.min(body.length, pos + needle.length + 84);
      out.push({
        date: entry.date,
        weekday: entry.weekday,
        kind: entry.kind,
        title: entry.title,
        where: entry.where,
        snippet: (start > 0 ? "…" : "") + body.slice(start, end) + (end < body.length ? "…" : ""),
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

  window.fetch = function (input, init) {
    var raw = typeof input === "string" ? input : (input && input.url) || "";
    var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    var matched = raw.match(/\/api\/(.*)$/);
    if (!matched) return nativeFetch(input, init);

    var rest = matched[1];
    var query = "";
    var qi = rest.indexOf("?");
    if (qi >= 0) {
      query = rest.slice(qi + 1);
      rest = rest.slice(0, qi);
    }
    var params = new URLSearchParams(query);

    if (method === "POST") {
      if (rest === "read") {
        var body = {};
        try { body = JSON.parse(init && init.body ? init.body : "{}"); } catch (e) { body = {}; }
        var kind = body.kind === "weekly" ? "weekly" : "daily";
        if (!body.date) return Promise.resolve(jsonResponse({ ok: false, error: "缺少日期" }, 400));
        saveRead(kind, body.date, body.read === true);
        return Promise.resolve(jsonResponse({ ok: true, date: body.date, read: body.read === true }));
      }
      return Promise.resolve(jsonResponse({ ok: false, error: "只读站点不支持此操作" }, 400));
    }

    if (rest === "reports") {
      return fetchJson("api/reports.json").then(function (data) {
        if (!data) return jsonResponse({ ok: false, error: "数据未发布" }, 500);
        return jsonResponse(overlayList(data, "daily", "reports"));
      });
    }
    if (rest === "weeklies") {
      return fetchJson("api/weeklies.json").then(function (data) {
        if (!data) return jsonResponse({ ok: false, error: "数据未发布" }, 500);
        return jsonResponse(overlayList(data, "weekly", "weeklies"));
      });
    }
    if (rest === "latest" || rest.indexOf("report/") === 0) {
      var dailyDate = rest === "latest" ? null : decodeURIComponent(rest.slice("report/".length));
      var dailyPromise = dailyDate
        ? Promise.resolve(dailyDate)
        : fetchJson("api/reports.json").then(function (data) {
            return data && data.latest ? data.latest.date : null;
          });
      return dailyPromise.then(function (date) {
        if (!date) return jsonResponse({ ok: false, error: "暂无日报" }, 404);
        return fetchJson("api/report/" + date + ".json").then(function (data) {
          if (!data) return jsonResponse({ ok: false, error: "没有这一期日报" }, 404);
          return jsonResponse(overlayReport(data, "daily", date));
        });
      });
    }
    if (rest === "weekly/latest" || rest.indexOf("weekly/") === 0) {
      var weeklyDate = rest === "weekly/latest" ? null : decodeURIComponent(rest.slice("weekly/".length));
      var weeklyPromise = weeklyDate
        ? Promise.resolve(weeklyDate)
        : fetchJson("api/weeklies.json").then(function (data) {
            return data && data.latest ? data.latest.date : null;
          });
      return weeklyPromise.then(function (date) {
        if (!date) return jsonResponse({ ok: false, error: "暂无周报" }, 404);
        return fetchJson("api/weekly/" + date + ".json").then(function (data) {
          if (!data) return jsonResponse({ ok: false, error: "没有这一期周报" }, 404);
          return jsonResponse(overlayReport(data, "weekly", date));
        });
      });
    }
    if (rest === "tags") {
      return fetchJson("api/tags.json").then(function (data) {
        return data ? jsonResponse(data) : jsonResponse({ ok: false, error: "标签数据未发布" }, 500);
      });
    }
    if (rest === "search") {
      return loadIndex().then(function (data) {
        var results = search(data.entries, params.get("q") || "", params.get("scope") || "daily");
        return jsonResponse({ ok: true, q: params.get("q") || "", scope: params.get("scope") || "daily", count: results.length, results: results });
      });
    }
    if (rest === "feedback/summary") {
      return Promise.resolve(jsonResponse({
        ok: true, records: { total: 0, effective: 0 },
        counts: { daily: { notInterested: 0, suggestions: 0 }, weekly: { notInterested: 0, suggestions: 0 } },
        topics: { daily: [], weekly: [] }, digests: {}, items: []
      }));
    }
    if (rest === "feedback") {
      return Promise.resolve(jsonResponse({ ok: true, kind: params.get("kind") || "daily", count: 0, feedback: [] }));
    }
    return Promise.resolve(jsonResponse({ ok: false, error: "unknown api" }, 404));
  };
})();
