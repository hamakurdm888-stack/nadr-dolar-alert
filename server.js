const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || "/data";
const SETTINGS_FILE = path.join(DATA_DIR, "rate-settings.json");
const ADMIN_PIN = process.env.ADMIN_PIN;
const CACHE_MS = 3 * 60 * 60 * 1000; // refresh upstream at most every 3 hours

app.use(express.json({ limit: "10kb" }));
app.use(express.static(path.join(__dirname, "public")));

let state = {
  mode: "auto",
  manualRate: null,
  rate: 1684,
  updatedAt: null,
  sourceUpdatedAt: null,
  lastFetchAt: 0
};

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadSettings() {
  try {
    ensureDataDir();
    if (fs.existsSync(SETTINGS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
      state = { ...state, ...saved, lastFetchAt: 0 };
    }
  } catch (error) {
    console.error("Could not load saved settings:", error.message);
  }
}

function saveSettings() {
  ensureDataDir();
  const toSave = {
    mode: state.mode,
    manualRate: state.manualRate,
    rate: state.rate,
    updatedAt: state.updatedAt,
    sourceUpdatedAt: state.sourceUpdatedAt
  };
  const temp = SETTINGS_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(toSave, null, 2));
  fs.renameSync(temp, SETTINGS_FILE);
}

async function fetchErbilRate(force = false) {
  if (!force && state.lastFetchAt && Date.now() - state.lastFetchAt < CACHE_MS) {
    return state.rate;
  }
  const url = "https://dinarlive.com/api/v2/get-price?id=5&location=erbil";
  const response = await fetch(url, { headers: { "Accept": "application/json" } });
  if (!response.ok) throw new Error(`Dinarlive returned HTTP ${response.status}`);
  const data = await response.json();
  const hundredUsd = Number(data.value);
  if (!Number.isFinite(hundredUsd) || hundredUsd <= 0) {
    throw new Error("Dinarlive response did not contain a valid value");
  }
  // Dinarlive item #5 is the market price for 100 USD. Convert it to 1 USD.
  state.rate = hundredUsd / 100;
  state.sourceUpdatedAt = data.created_at || null;
  state.lastFetchAt = Date.now();
  state.updatedAt = new Date().toISOString();
  if (state.mode === "auto") saveSettings();
  return state.rate;
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PIN) {
    return res.status(503).json({ error: "ADMIN_PIN لە Railway دانەنراوە." });
  }
  if (req.get("x-admin-pin") !== ADMIN_PIN) {
    return res.status(401).json({ error: "وشەی نهێنی هەڵەیە." });
  }
  next();
}

app.get("/api/rate", async (req, res) => {
  try {
    if (state.mode === "auto") await fetchErbilRate();
    res.set("Cache-Control", "no-store");
    res.json({
      rate: state.rate,
      mode: state.mode,
      updatedAt: state.updatedAt,
      sourceUpdatedAt: state.sourceUpdatedAt,
      location: "erbil",
      source: state.mode === "auto" ? "Dinarlive" : "manual"
    });
  } catch (error) {
    console.error("Rate refresh failed:", error.message);
    // Keep and return the last known value if the upstream service is temporarily unavailable.
    if (state.rate > 0) {
      return res.json({
        rate: state.rate,
        mode: state.mode,
        updatedAt: state.updatedAt,
        sourceUpdatedAt: state.sourceUpdatedAt,
        location: "erbil",
        source: "last-known",
        warning: "نرخی نوێ وەرنەگیرا؛ دوا نرخ بەکاردەهێنرێت."
      });
    }
    res.status(502).json({ error: "نرخی بازاڕ وەرنەگیرا." });
  }
});

app.post("/api/rate/manual", requireAdmin, (req, res) => {
  const rate = Number(req.body && req.body.rate);
  if (!Number.isFinite(rate) || rate < 1 || rate > 1000000) {
    return res.status(400).json({ error: "نرخەکە دروست نییە." });
  }
  state.mode = "manual";
  state.manualRate = rate;
  state.rate = rate;
  state.updatedAt = new Date().toISOString();
  saveSettings();
  res.json({ ok: true, rate: state.rate, mode: state.mode, updatedAt: state.updatedAt });
});

app.post("/api/rate/auto", requireAdmin, async (req, res) => {
  state.mode = "auto";
  state.manualRate = null;
  state.lastFetchAt = 0;
  try {
    await fetchErbilRate(true);
    saveSettings();
    res.json({ ok: true, rate: state.rate, mode: state.mode, updatedAt: state.updatedAt });
  } catch (error) {
    saveSettings();
    res.status(502).json({ error: "نرخی ئۆتۆماتیکی ئێستا وەرنەگیرا؛ دواتر هەوڵ بدەرەوە." });
  }
});

app.get("/healthz", (req, res) => res.json({ ok: true }));

loadSettings();
app.listen(PORT, () => console.log(`NADR Dollar Alert listening on ${PORT}`));
