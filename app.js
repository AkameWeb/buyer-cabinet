/* ============================================================
   Данные:
   - order.json   → шапка заявки (номер, реквизиты, итог, счёт)
   - positions.csv → товарные позиции
   Если CSV недоступен — позиции берутся из order.json.
   Если order.json недоступен — показываем ошибку.
   ============================================================ */

const STEPS = [
  { key:"received",         name:"Заявка получена",       hint:"Приняли в работу" },
  { key:"processing",       name:"Подбор товаров",        hint:"Сотрудники подбирают позиции" },
  { key:"offer_ready",      name:"Предложение готово",    hint:"Нужно ваше подтверждение" },
  { key:"awaiting_payment", name:"Ожидает оплаты",        hint:"Счёт выставлен" },
  { key:"paid",             name:"Оплачено",              hint:"Готовим отгрузку" },
  { key:"shipped",          name:"Отгружено",             hint:"Передано в доставку" }
];

const STATE_META = {
  processing:       { pill:"Обрабатывается",       cls:"info", step:"processing",       next:"Мы подбираем товары поставщиков. 1 позиция ещё в работе — итог может измениться. Действий от вас пока не требуется.", actions:[] },
  offer_ready:      { pill:"Нужно подтверждение",  cls:"warn", step:"offer_ready",      next:"Предложение готово. Проверьте позиции и подтвердите заявку — после этого мы выставим счёт.", actions:[{ id:"confirm", label:"Подтвердить заявку", primary:true }] },
  awaiting_payment: { pill:"Ожидает оплаты",       cls:"warn", step:"awaiting_payment", next:"Счёт выставлен. Скачайте PDF-счёт и оплатите по реквизитам (учебный документ).", actions:[{ id:"pay", label:"Оплатить (учебно)", primary:true }] },
  paid:             { pill:"Оплачено",             cls:"ok",   step:"paid",             next:"Оплата получена. Готовим товары к отгрузке — сроки указаны в позициях.", actions:[] },
  shipped:          { pill:"Отгружено",            cls:"ok",   step:"shipped",          next:"Заказ отгружен. Ожидайте доставку.", actions:[] },
  cancelled:        { pill:"Отменено",             cls:"bad",  step:null,               next:"Заявка отменена. Если это ошибка — создайте новую заявку.", actions:[] }
};

const params = new URLSearchParams(location.search);
let currentState = STATE_META[params.get("state")] ? params.get("state") : "processing";
let ORDER = null;
let positionsSource = "—";

const fmtRub = kop => (kop/100).toLocaleString("ru-RU",{maximumFractionDigits:0}) + " ₽";

function resolveInvoiceUrl(u){
  if(!u) return "materials/invoice-demo.pdf";
  return u.startsWith("/") ? u.slice(1) : u;
}

/* ---------- CSV парсер (учитывает кавычки и запятые внутри) ---------- */
function parseCSV(text){
  const rows = [];
  let row = [], cur = "", inQuotes = false;
  const s = text.replace(/^\uFEFF/, ""); // BOM
  for(let i = 0; i < s.length; i++){
    const ch = s[i];
    if(inQuotes){
      if(ch === '"' && s[i+1] === '"'){ cur += '"'; i++; }
      else if(ch === '"'){ inQuotes = false; }
      else cur += ch;
    } else {
      if(ch === '"'){ inQuotes = true; }
      else if(ch === ','){ row.push(cur); cur = ""; }
      else if(ch === '\n'){ row.push(cur); rows.push(row); row = []; cur = ""; }
      else if(ch === '\r'){ /* skip */ }
      else cur += ch;
    }
  }
  if(cur.length || row.length){ row.push(cur); rows.push(row); }
  return rows.filter(r => r.length && r.some(c => c.trim() !== ""));
}

function csvToItems(text){
  const rows = parseCSV(text);
  if(!rows.length) return [];
  const header = rows[0].map(h => h.trim());
  const idx = Object.fromEntries(header.map((h,i) => [h, i]));
  const num = v => (v === "" || v == null) ? null : Number(v);
  return rows.slice(1).map(r => ({
    id: Number(r[idx.id]),
    clientName: r[idx.clientName],
    supplierName: r[idx.supplierName] || null,
    supplierSku: r[idx.supplierSku] || null,
    quantity: Number(r[idx.quantity]),
    unit: r[idx.unit],
    unitPriceKopecks: num(r[idx.unitPriceKopecks]),
    lineTotalKopecks: num(r[idx.lineTotalKopecks]),
    shippingEta: r[idx.shippingEta] || null,
    status: r[idx.status] || "pending"
  }));
}

/* ---------- загрузка ---------- */
async function loadOrder(){
  const res = await fetch("order.json", { cache: "no-store" });
  if(!res.ok) throw new Error(`order.json: HTTP ${res.status}`);
  const data = await res.json();
  if(!data || !Array.isArray(data.items)) throw new Error("order.json: неверная структура");
  return data;
}

async function loadPositions(){
  try {
    const res = await fetch("positions.csv", { cache: "no-store" });
    if(!res.ok) throw new Error(`positions.csv: HTTP ${res.status}`);
    const text = await res.text();
    const items = csvToItems(text);
    if(!items.length) throw new Error("positions.csv: пусто");
    return { items, source: "positions.csv" };
  } catch(err){
    console.warn("positions.csv не загружен, позиции из order.json:", err.message);
    return { items: ORDER.items, source: "order.json (items)" };
  }
}

function setDataSource(label, ok){
  const el = document.getElementById("dataSource");
  if(!el) return;
  el.textContent = label;
  el.className = "pill " + (ok ? "ok" : "bad");
  el.hidden = false;
}

/* ---------- рендеры ---------- */
function renderPayer(){
  const p = ORDER.payer || {};
  document.getElementById("payerKv").innerHTML = `
    <dt>Наименование</dt><dd>${p.name ?? "—"}</dd>
    <dt>ИНН / КПП</dt><dd>${p.inn ?? "—"} / ${p.kpp ?? "—"}</dd>
    <dt>Адрес</dt><dd>${p.address ?? "—"}</dd>
    <dt>E-mail</dt><dd>${p.email ?? "—"}</dd>
  `;
  document.getElementById("payerNote").textContent = p.note ?? "";
}

function renderItems(){
  const items = ORDER.items;
  document.getElementById("itemsList").innerHTML = items.map(it => {
    const pending = it.status === "pending";
    return `
      <div class="item ${pending ? "pending" : ""}">
        <div class="col-name">
          <div class="name-client">${it.id}. ${it.clientName}</div>
          ${pending
            ? `<div class="name-supplier pending-box">Товар поставщика ещё не подобран</div>
               <div class="pending-box" style="margin-top:4px">Позиция в работе — цена и срок отгрузки появятся после подбора.</div>`
            : `<div class="name-supplier">Предложение: <b>${it.supplierName}</b></div>
               <div class="sku">Артикул: ${it.supplierSku}</div>
               <div class="eta">Срок отгрузки: ${it.shippingEta}</div>`}
        </div>
        <div class="num">${it.quantity} ${it.unit}</div>
        <div class="num">${pending ? `<span class="price-na">—</span>` : fmtRub(it.unitPriceKopecks)}</div>
        <div class="num">${pending ? `<span class="price-na">ожидает подбора</span>` : fmtRub(it.lineTotalKopecks)}</div>
      </div>`;
  }).join("");

  const pendingItems = items.filter(i => i.status === "pending");
  document.getElementById("itemsSummary").textContent =
    `— ${ORDER.processedCount} подобрано, ${ORDER.totalCount - ORDER.processedCount} ожидает подбора · источник: ${positionsSource}`;

  document.getElementById("pendingNote").textContent = pendingItems.length
    ? `Позиция ${pendingItems.map(i => i.id).join(", ")} ожидает подбора и в итог не включена. Отсутствие цены — не бесплатный товар.`
    : "Все позиции подобраны.";
}

function renderTotals(){
  const total = fmtRub(ORDER.totalKopecks);
  document.getElementById("totalVal").textContent = total;
  document.getElementById("totalValBottom").textContent = total;
  document.getElementById("totalLabel").textContent =
    `Итог по ${ORDER.processedCount} подобранным позициям`;
  document.getElementById("totalFootnoteLabel").textContent =
    `Итог по оценённым позициям (${ORDER.processedCount} из ${ORDER.totalCount})`;

  const pendingCount = ORDER.totalCount - ORDER.processedCount;
  document.getElementById("totalNotice").textContent = pendingCount > 0
    ? `Итог предварительный: ${pendingCount} позиция ещё ожидает подбора и в сумму не включена. После подбора итог может измениться — мы обновим счёт и уведомим вас.`
    : "Все позиции подобраны, итог окончательный.";

  document.getElementById("invoiceNote").textContent =
    `Счёт ${ORDER.invoice?.number ?? "—"} · учебный документ, не для оплаты.`;

  const url = resolveInvoiceUrl(ORDER.invoice?.url);
  const dl = document.getElementById("downloadInvoice");
  dl.href = url;
  dl.setAttribute("download", ORDER.invoice?.filename || "invoice.pdf");
  document.getElementById("openInvoice").href = url;
}

function renderStatus(){
  const meta = STATE_META[currentState];
  document.getElementById("orderTitle").textContent = `Заявка №${ORDER.number}`;

  const pill = document.getElementById("statusPill");
  pill.textContent = meta.pill;
  pill.className = "pill " + meta.cls;

  document.getElementById("actionBadge").hidden =
    !(currentState === "offer_ready" || currentState === "awaiting_payment");

  const stepIdx = STEPS.findIndex(s => s.key === meta.step);
  document.getElementById("stepper").innerHTML = STEPS.map((s,i) => {
    const cls = stepIdx === -1 ? "" : (i < stepIdx ? "done" : i === stepIdx ? "current" : "");
    return `<div class="step ${cls}">
      <div class="idx">Шаг ${i+1}</div>
      <div class="name">${s.name}</div>
      <div class="hint">${s.hint}</div>
    </div>`;
  }).join("");

  const nextEl = document.getElementById("nextStep");
  nextEl.className = "notice" + (
    currentState === "processing" || currentState === "paid" || currentState === "shipped" ? " info" : ""
  );
  nextEl.innerHTML = `<b>Что дальше:</b> ${meta.next}`;

  document.getElementById("subtitle").textContent =
    `Заявка получена · ${ORDER.totalCount} позиций · подобрано ${ORDER.processedCount}`;

  const pay = document.getElementById("payPill");
  if(currentState === "paid" || currentState === "shipped"){ pay.textContent="Оплачено"; pay.className="pill ok"; }
  else if(currentState === "awaiting_payment"){ pay.textContent="Счёт выставлен"; pay.className="pill warn"; }
  else if(currentState === "cancelled"){ pay.textContent="—"; pay.className="pill bad"; }
  else { pay.textContent="Не оплачено"; pay.className="pill warn"; }

  const actionsEl = document.getElementById("actions");
  actionsEl.innerHTML = "";
  meta.actions.forEach(a => {
    const btn = document.createElement("button");
    btn.className = "btn " + (a.primary ? "btn-primary" : "btn-ghost");
    btn.textContent = a.label;
    btn.addEventListener("click", () => handleAction(a.id));
    actionsEl.appendChild(btn);
  });
}

function handleAction(id){
  if(id === "confirm") currentState = "awaiting_payment";
  if(id === "pay")     currentState = "paid";
  renderStatus();
}

function renderLoadError(err){
  setDataSource("данные: ошибка загрузки", false);
  document.getElementById("subtitle").textContent = "Не удалось загрузить данные";
  document.getElementById("nextStep").className = "notice";
  document.getElementById("nextStep").innerHTML =
    `<b>Не удалось загрузить данные заявки.</b> ${err.message}.<br>` +
    `Откройте страницу через локальный сервер или HTTPS-ссылку — при file:// браузер блокирует fetch.`;
}

/* ---------- init ---------- */
(async function init(){
  try {
    ORDER = await loadOrder();
    const pos = await loadPositions();
    ORDER.items = pos.items;
    positionsSource = pos.source;
    setDataSource(`данные: order.json + ${pos.source}`, true);
    renderPayer();
    renderItems();
    renderTotals();
    renderStatus();
  } catch(err){
    console.error(err);
    renderLoadError(err);
  }
})();