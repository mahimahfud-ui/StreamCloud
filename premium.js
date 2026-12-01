/* StreamCloud premium behaviour layer. Loaded after the inline scripts in index.html. */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var slug = function (n) { return String(n).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  var toast = function (m) { if (window.scToast) window.scToast(m); };
  var cat = function () { return window.MAHIFLIX_CATALOG || { sites: [], apps: [] }; };
  var q = $("#q"), adF = $("#adFilter"), sortS = $("#sortSelect"), tools = $(".catalog-selects"), chips = $(".filter-chips");
  if (!q || !tools || !chips || !adF || !sortS) return;
  var favOnly = false;

  function mk(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  /* Toolbar: favourites chip, grid/list toggle, reset */
  var favChip = mk("button", "sc-chip", "Favourites"); favChip.type = "button"; favChip.setAttribute("aria-pressed", "false");
  chips.appendChild(favChip);
  var seg = mk("div", "sc-seg"); seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Layout");
  var gridBtn = mk("button", "", "Grid"), listBtn = mk("button", "", "List"); gridBtn.type = listBtn.type = "button";
  seg.appendChild(gridBtn); seg.appendChild(listBtn); tools.appendChild(seg);
  var resetBtn = mk("button", "sc-reset", "Reset filters"); resetBtn.type = "button"; resetBtn.hidden = true; tools.appendChild(resetBtn);

  function setView(v) {
    document.documentElement.classList.toggle("list-view", v === "list");
    gridBtn.setAttribute("aria-pressed", String(v !== "list")); listBtn.setAttribute("aria-pressed", String(v === "list"));
    store.set("streamcloud-view", v);
  }
  gridBtn.addEventListener("click", function () { setView("grid"); });
  listBtn.addEventListener("click", function () { setView("list"); });
  setView(store.get("streamcloud-view", "grid") === "list" ? "list" : "grid");

  function isFiltered() {
    var chip = $(".filter-chip.active");
    return !!q.value.trim() || adF.value !== "all" || sortS.value !== "score" || (chip && chip.dataset.filter !== "all");
  }

  /* Re-applied after every render of the catalogue */
  function apply() {
    var view = $(".view.active"); if (!view) return;
    var shown = 0;
    $$(".card", view).forEach(function (c) {
      var hide = favOnly && store.get("mahiflix-favorite:" + slug(c.dataset.name || ""), "") !== "1";
      c.classList.toggle("sc-hide", hide);
      if (!hide && c.style.display !== "none") shown++;
      var f = $(".fav", c);
      if (f) {
        var on = f.dataset.on === "1";
        f.setAttribute("aria-pressed", String(on));
        f.setAttribute("aria-label", (on ? "Remove " : "Add ") + c.dataset.name + (on ? " from" : " to") + " Favourites");
      }
    });
    var empty = $("#empty");
    if (favOnly && !shown && empty) { empty.textContent = "No favourites here yet. Press + on a card to save it."; empty.style.display = "block"; }
    else if (empty && !favOnly) { empty.style.display = ""; }
    favChip.classList.toggle("on", favOnly); favChip.setAttribute("aria-pressed", String(favOnly));
    resetBtn.hidden = !(favOnly || isFiltered());
  }
  favChip.addEventListener("click", function () { favOnly = !favOnly; if (!favOnly) { var e = $("#empty"); if (e) e.style.display = "none"; } apply(); });
  resetBtn.addEventListener("click", function () {
    favOnly = false;
    q.value = ""; q.dispatchEvent(new Event("input", { bubbles: true }));
    adF.value = "all"; adF.dispatchEvent(new Event("change", { bubbles: true }));
    sortS.value = "score"; sortS.dispatchEvent(new Event("change", { bubbles: true }));
    var all = $('.filter-chip[data-filter="all"]'); if (all) all.click();
    apply(); toast("Filters reset");
  });
  var mo = new MutationObserver(apply);
  ["sitesView", "appsView", "musicView", "gamingView"].forEach(function (id) { var v = document.getElementById(id); if (v) mo.observe(v, { childList: true, subtree: true }); });
  ["input", "change", "click"].forEach(function (ev) { document.addEventListener(ev, function () { setTimeout(apply, 0); }); });

  /* Recently visited (recorded only when a card or link is activated) */
  var RK = "streamcloud-recent-v1";
  var panel = mk("section", "sc-recent"); panel.id = "scRecent"; panel.hidden = true; panel.setAttribute("aria-label", "Recently visited");
  panel.innerHTML = "<div class='sc-recent-head'><h2>Recently visited</h2><button type='button' id='scRecentClear'>Clear history</button></div><ul></ul>";
  var anchor = $(".catalog-tools"); if (anchor) anchor.insertAdjacentElement("afterend", panel);
  function recents() {
    try { var a = JSON.parse(store.get(RK, "[]")); return Array.isArray(a) ? a.filter(function (x) { return x && x.name && /^https?:/.test(x.url || ""); }).slice(0, 8) : []; } catch (e) { return []; }
  }
  function paint() {
    var list = recents(); panel.hidden = !list.length;
    $("ul", panel).innerHTML = list.map(function (x) {
      return "<li><a href='" + esc(x.url) + "' target='_blank' rel='noopener noreferrer' data-rname='" + esc(x.name) + "' data-rtype='" + esc(x.type) + "'><span class='sc-dot' aria-hidden='true'>" + esc(x.name.slice(0, 2).toUpperCase()) + "</span><span>" + esc(x.name) + "</span><small>" + (x.type === "site" ? "Website" : x.type === "gaming" ? "Gaming website" : x.type === "music" ? "Music app" : "Movie app") + "</small></a></li>";
    }).join("");
  }
  function remember(item, type) {
    if (!item || !item.url) return;
    var list = recents().filter(function (x) { return !(x.name === item.name && x.type === type); });
    list.unshift({ name: item.name, type: type, url: item.url });
    store.set(RK, JSON.stringify(list.slice(0, 8)));
    setTimeout(paint, 0);
  }
  $("#scRecentClear").addEventListener("click", function () { store.del(RK); paint(); toast("History cleared"); });
  function typeOf(c) { return c.closest("#sitesView") ? "site" : c.closest("#gamingView") ? "gaming" : (c.dataset.category === "music" ? "music" : "movie"); }
  function find(name, type) {
    var C = cat(), list = type === "site" ? C.sites : type === "gaming" ? (C.gaming || []) : C.apps;
    return list.filter(function (i) { return String(i.name).toLowerCase() === String(name).toLowerCase() && (type === "site" || type === "gaming" || (i.appType || "movie") === type); })[0];
  }
  /* Capture clicks before the site's own navigation handlers run. */
  window.addEventListener("click", function (e) {
    var t = e.target; if (!t.closest) return;
    var r = t.closest(".sc-recent a");
    if (r) { remember(find(r.dataset.rname, r.dataset.rtype), r.dataset.rtype); return; }
    if (t.closest("#detailVisit")) {
      var siteView = $("#sitesView"), gamingView = $("#gamingView");
      var type = siteView && siteView.classList.contains("active") ? "site" : gamingView && gamingView.classList.contains("active") ? "gaming" : null, n = $("#detailTitle").textContent;
      var item = type ? find(n, type) : (find(n, "movie") || find(n, "music"));
      if (item) remember(item, type || item.appType || "movie");
      return;
    }
    if (t.closest(".fav,.arrow,[data-detail]")) return;
    var c = t.closest(".card"); if (!c) return;
    if (t.closest("button") && !t.closest("a")) return;
    var ty = typeOf(c); remember(find(c.dataset.name, ty), ty);
  }, true);
  window.addEventListener("keydown", function (e) {
    if ((e.key !== "Enter" && e.key !== " ") || !e.target.classList || !e.target.classList.contains("card")) return;
    var ty = typeOf(e.target); remember(find(e.target.dataset.name, ty), ty);
  }, true);


  /* Premium button micro-interactions: pointer spotlight, click ripple and
     a short visual acknowledgement when a verified download action is chosen. */
  var tactileSelector = ".btn, .open-link:not(.download-unavailable), .round.go, .site-open, .modal-action, .wl-open, .install-app, .sc-reset, .filter-chip, .sc-chip, .sc-seg button";

  function tactileControl(target) {
    return target && target.closest ? target.closest(tactileSelector) : null;
  }

  function setSpotlight(control, clientX, clientY) {
    var rect = control.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    var y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    control.style.setProperty("--mx", (x / rect.width * 100).toFixed(2) + "%");
    control.style.setProperty("--my", (y / rect.height * 100).toFixed(2) + "%");
  }

  function addRipple(control, clientX, clientY) {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var rect = control.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var diameter = Math.ceil(Math.max(rect.width, rect.height) * 2.15);
    var x = Number.isFinite(clientX) ? clientX - rect.left : rect.width / 2;
    var y = Number.isFinite(clientY) ? clientY - rect.top : rect.height / 2;
    var ripple = document.createElement("span");
    ripple.className = "sc-ripple";
    if (control.matches(".btn.play, .modal-action.primary, .round.go")) ripple.classList.add("sc-ripple--dark");
    ripple.setAttribute("aria-hidden", "true");
    ripple.style.width = diameter + "px";
    ripple.style.height = diameter + "px";
    ripple.style.left = (x - diameter / 2) + "px";
    ripple.style.top = (y - diameter / 2) + "px";
    control.appendChild(ripple);
    ripple.addEventListener("animationend", function () { ripple.remove(); }, { once: true });
    window.setTimeout(function () { if (ripple.isConnected) ripple.remove(); }, 1000);
  }

  /* Batch pointer spotlight work to one layout read/write per animation frame. */
  var spotlightFrame = 0, spotlightPointer = null;
  document.addEventListener("pointermove", function (event) {
    if (event.pointerType === "touch") return;
    spotlightPointer = { target: event.target, x: event.clientX, y: event.clientY };
    if (spotlightFrame) return;
    spotlightFrame = window.requestAnimationFrame(function () {
      spotlightFrame = 0;
      var pointer = spotlightPointer;
      spotlightPointer = null;
      if (!pointer || !pointer.target || !pointer.target.isConnected) return;
      var control = tactileControl(pointer.target);
      if (control) setSpotlight(control, pointer.x, pointer.y);
    });
  }, { passive: true });

  document.addEventListener("pointerdown", function (event) {
    if (!event.isPrimary || (event.button != null && event.button !== 0)) return;
    var control = tactileControl(event.target);
    if (!control || control.matches(":disabled, [aria-disabled='true']")) return;
    setSpotlight(control, event.clientX, event.clientY);
    addRipple(control, event.clientX, event.clientY);
  }, { passive: true });

  /* Keyboard activation has no pointerdown; provide a centered ripple for it. */
  document.addEventListener("click", function (event) {
    if (event.detail !== 0) return;
    var control = tactileControl(event.target);
    if (!control || control.matches(":disabled, [aria-disabled='true']")) return;
    addRipple(control);
  }, true);

  document.addEventListener("click", function (event) {
    var download = event.target.closest && event.target.closest(".open-link.download-link:not(.download-unavailable)");
    if (!download || download.matches(":disabled, [aria-disabled='true']")) return;
    download.classList.add("is-started");
    if (download._scStartedTimer) window.clearTimeout(download._scStartedTimer);
    download._scStartedTimer = window.setTimeout(function () {
      download.classList.remove("is-started");
      download._scStartedTimer = null;
    }, 1100);
  }, true);

  paint(); apply();
})();