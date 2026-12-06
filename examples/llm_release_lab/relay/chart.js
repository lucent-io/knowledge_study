/* Discrete samples in HTTP response order (not a continuous time series). */
(() => {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const captions = {
    baseline: "基线", published: "上线", "fault-B": "故障注入",
    "after-switch": "回切后", "old-B": "旧流完成", "after-retire": "退役后"
  };
  const compact = {
    baseline: "基线", published: "上线", "fault-B": "故障",
    "after-switch": "回切", "old-B": "旧流", "after-retire": "退役"
  };
  const observers = new WeakMap();
  function make(tag, attrs, parent, label) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    if (label !== undefined) el.textContent = String(label);
    if (parent) parent.appendChild(el);
    return el;
  }
  window.drawRelayChart = function (container, rawRows, selectedId, onSelect) {
    if (!container) return;
    observers.get(container)?.disconnect();
    observers.delete(container);
    const rows = (rawRows || []).filter(r => Number.isFinite(r.ms) && r.ms >= 0);
    container.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "relay-chart";
    container.appendChild(wrap);
    if (!rows.length) {
      wrap.classList.add("relay-chart--empty");
      wrap.textContent = "当前筛选下没有请求记录";
      return;
    }
    const svg = make("svg", {class: "relay-chart__svg", role: "group",
      "aria-label": "按响应记录顺序排列的请求延迟，单位毫秒。可选择每个样本。"}, wrap);
    let selected = selectedId;
    let previousWidth = 0;
    function paint() {
      const width = Math.max(230, Math.round(wrap.getBoundingClientRect().width || 640));
      if (width === previousWidth) return;
      previousWidth = width;
      const W = width, H = 194, padL = W < 420 ? 30 : 38, padR = 4;
      const top = 17, bottom = 158, yThreshold = 100;
      const max = Math.max(200, 50 * Math.ceil(Math.max(...rows.map(r => r.ms)) / 50));
      const y = v => bottom - (bottom - top) * v / max;
      const col = (W - padL - padR) / rows.length;
      const bw = Math.min(34, Math.max(12, col * 0.36));
      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      svg.replaceChildren();
      // Focused or selected column, positioned below all marks.
      const bands = rows.map((_, i) => make("rect", {
        x: padL + i * col + 2, y: 3, width: col - 4, height: bottom - 1,
        class: "relay-chart__band", fill: "transparent"
      }, svg));
      const ticks = max === 200 ? [0,50,100,150,200] : [0,100,max];
      for (const t of ticks) {
        make("line", {x1: padL, x2: W - padR, y1: y(t), y2:y(t),
          class: t === yThreshold ? "relay-chart__limit" : "relay-chart__grid"}, svg);
        make("text", {x: padL - 8, y: y(t) + 4, "text-anchor":"end",
          class:t === yThreshold ? "relay-chart__tick relay-chart__tick--limit" : "relay-chart__tick"}, svg, t);
      }
      const groups = [];
      function activate(id, report) {
        selected = id;
        groups.forEach((el, idx) => {
          const active = rows[idx].id === selected;
          el.setAttribute("aria-pressed", String(active));
          bands[idx].classList.toggle("is-selected", active);
        });
        if (report && typeof onSelect === "function") onSelect(id, rows.find(r => r.id === id));
      }
      rows.forEach((r, i) => {
        const mid = padL + (i + .5) * col, ty = y(r.ms);
        const label = captions[r.id] || r.id;
        const group = make("g", {role:"button", tabindex:"0", class:"relay-chart__sample",
          "data-request-id":r.id, "aria-pressed":String(r.id === selected),
          "aria-label": label + "，" + r.id + "，版本 " + r.version + "，" + r.ms + " 毫秒" +
            (r.ms > yThreshold ? "，超过一百毫秒" : "")}, svg);
        groups.push(group);
        make("title", {}, group, label + " · " + r.version + " · " + r.ms + " ms");
        make("rect", {x: mid-col/2+1, y:3, width: Math.max(1,col-2), height:H-5,
          class:"relay-chart__hit", fill:"transparent"}, group);
        make("rect", {x:mid-bw/2, y:ty, width:bw, height:Math.max(0.8,bottom-ty),
          class:r.version === "B" ? "relay-chart__bar relay-chart__bar--b" : "relay-chart__bar relay-chart__bar--a"}, group);
        // Only the actual injected fault is marked amber. old-B includes a deliberate hold.
        if (r.id === "fault-B" && r.ms > yThreshold) {
          make("rect", {x:mid-bw/2,y:ty,width:bw,height:3,class:"relay-chart__fault-cap"}, group);
        }
        make("text", {x:mid,y:Math.max(12,ty-7),"text-anchor":"middle",class:"relay-chart__value"}, group, r.ms.toFixed(1));
        make("text", {x:mid,y:bottom+23,"text-anchor":"middle",class:"relay-chart__caption"}, group,
          (col < 65 && compact[r.id]) || label);
        group.addEventListener("click", () => activate(r.id, true));
        group.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(r.id, true); }
          else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            groups[(i + groups.length + (event.key === "ArrowLeft" ? -1 : 1)) % groups.length].focus();
          }
        });
      });
      activate(selected, false);
    }
    paint();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(paint);
      observer.observe(wrap);
      observers.set(container, observer);
    }
  };
})();
