const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  runCalendarUpdate,
  formatDateYMD,
  assignConcertVenueColorsByVolume,
  resolveVenueTagAndColor,
  resolveStyleTagAndColor,
  extractConcertVenuesCatalog,
  extractTheaterVenuesCatalog,
  extractExhibitionVenuesCatalog,
  extractConcertStylesCatalog,
  isFreeEventPrice,
  VALID_SHOW_TYPES
} = require('./scraperEngine');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const CITIES_DIR = path.join(DATA_DIR, 'cities');
const APORTACIONES_DIR = path.join(DATA_DIR, 'aportaciones');
const APORTACIONES_IMAGES_DIR = path.join(APORTACIONES_DIR, 'images');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const USER_PROFILES_PATH = path.join(DATA_DIR, 'user_profiles.json');
const SHARED_ATTENDANCE_PATH = path.join(DATA_DIR, 'shared_attendance.json');
const SOCIAL_MAILBOX_PATH = path.join(DATA_DIR, 'social_mailbox.json');
const SOCIAL_LOCATIONS_PATH = path.join(DATA_DIR, 'social_locations.json');
const TICKET_RESALES_PATH = path.join(DATA_DIR, 'ticket_resales.json');
const COMMUNITY_EVENTS_PATH = path.join(DATA_DIR, 'community_events.json');
const ACCESS_LOGS_PATH = path.join(DATA_DIR, 'access_logs.json');
const DEFAULT_GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID ||
  '108535358368-9rfnr7kk4iklcp6qd7rq9cu5luivr2l2.apps.googleusercontent.com';

const ADMIN_COOKIE_NAME = 'go2enjoy_admin_session';
const ADMIN_SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const adminLoginAttempts = new Map();
const serverStats = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  apiRequests: 0,
  recentErrors: []
};

// =========================================================================
// GITHUB DATA-STORE SYNC (PERSISTENCIA EN RAMA DEDICADA `data-store`)
// =========================================================================
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || '').trim();
const GITHUB_REPO = String(process.env.GITHUB_REPO || 'gaudiramone/go2enjoy').trim();
const GITHUB_DATA_BRANCH = String(process.env.GITHUB_DATA_BRANCH || 'data-store').trim();
const GITHUB_SYNC_FILES = [
  'config.json',
  'db.json',
  'user_profiles.json',
  'shared_attendance.json',
  'social_mailbox.json',
  'community_events.json',
  'ticket_resales.json',
  'artist_promotions.json',
  'access_logs.json'
];

const githubDataStoreState = {
  enabled: Boolean(GITHUB_TOKEN && GITHUB_REPO.includes('/')),
  repo: GITHUB_REPO,
  branch: GITHUB_DATA_BRANCH,
  initialized: false,
  lastSyncAt: null,
  lastError: null,
  fileShas: new Map(),
  timers: new Map(),
  queues: new Map()
};

async function githubApi(endpoint, options = {}) {
  const url = `https://api.github.com${endpoint}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'go2enjoy-server',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

async function ensureGitHubDataBranch() {
  if (!githubDataStoreState.enabled) return false;
  const refPath = `/repos/${GITHUB_REPO}/git/ref/heads/${encodeURIComponent(GITHUB_DATA_BRANCH)}`;
  const check = await githubApi(refPath);
  if (check.ok) return true;
  if (check.status !== 404) {
    throw new Error(`Error comprobando rama ${GITHUB_DATA_BRANCH}: HTTP ${check.status}`);
  }

  const repoInfo = await githubApi(`/repos/${GITHUB_REPO}`);
  const baseBranch = repoInfo.json?.default_branch || 'main';
  const baseRef = await githubApi(`/repos/${GITHUB_REPO}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
  const baseSha = baseRef.json?.object?.sha;
  if (!baseSha) {
    throw new Error(`No se encontró SHA base de la rama ${baseBranch}`);
  }

  const create = await githubApi(`/repos/${GITHUB_REPO}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({
      ref: `refs/heads/${GITHUB_DATA_BRANCH}`,
      sha: baseSha
    })
  });
  if (!create.ok && create.status !== 422) {
    throw new Error(`No se pudo crear la rama ${GITHUB_DATA_BRANCH}: HTTP ${create.status}`);
  }
  console.log(`✅ Rama GitHub '${GITHUB_DATA_BRANCH}' lista en ${GITHUB_REPO}`);
  return true;
}

function encodeDataRelPath(relPath) {
  return String(relPath).split('/').map(encodeURIComponent).join('/');
}

async function pullFileFromGitHub(fileName) {
  const relEncoded = encodeDataRelPath(fileName);
  const res = await githubApi(`/repos/${GITHUB_REPO}/contents/data/${relEncoded}?ref=${encodeURIComponent(GITHUB_DATA_BRANCH)}`);
  if (res.status === 404) {
    const localPath = path.join(DATA_DIR, fileName);
    if (fs.existsSync(localPath)) {
      await pushFileToGitHub(fileName);
    }
    return;
  }
  if (!res.ok) {
    throw new Error(`Pull ${fileName} falló: HTTP ${res.status}`);
  }
  let base64Content = res.json?.content || '';
  if (!base64Content && res.json?.sha) {
    // GitHub Contents API devuelve content vacío para ficheros > 1 MB; usar Git Blobs API
    const blobRes = await githubApi(`/repos/${GITHUB_REPO}/git/blobs/${encodeURIComponent(res.json.sha)}`);
    if (!blobRes.ok || !blobRes.json?.content) {
      throw new Error(`Pull blob ${fileName} falló: HTTP ${blobRes.status}`);
    }
    base64Content = blobRes.json.content;
  }
  if (!base64Content) {
    throw new Error(`Pull ${fileName} sin contenido (HTTP ${res.status})`);
  }
  const rawBuf = Buffer.from(String(base64Content).replace(/\n/g, ''), 'base64');
  const localPath = path.join(DATA_DIR, fileName);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  if (/\.(jpe?g|png|webp|gif)$/i.test(fileName)) {
    fs.writeFileSync(localPath, rawBuf);
  } else {
    fs.writeFileSync(localPath, rawBuf.toString('utf8'), 'utf8');
  }
  githubDataStoreState.fileShas.set(fileName, res.json.sha);
  githubDataStoreState.lastSyncAt = new Date().toISOString();
}

async function pushFileToGitHub(fileName, retryOnConflict = true) {
  if (!githubDataStoreState.enabled) return;
  const localPath = path.join(DATA_DIR, fileName);
  if (!fs.existsSync(localPath)) return;

  const relEncoded = encodeDataRelPath(fileName);
  const contentB64 = fs.readFileSync(localPath).toString('base64');
  let sha = githubDataStoreState.fileShas.get(fileName);
  if (!sha) {
    const existing = await githubApi(`/repos/${GITHUB_REPO}/contents/data/${relEncoded}?ref=${encodeURIComponent(GITHUB_DATA_BRANCH)}`);
    if (existing.ok && existing.json?.sha) {
      sha = existing.json.sha;
      githubDataStoreState.fileShas.set(fileName, sha);
    }
  }

  const body = {
    message: `chore(data-store): update data/${fileName}`,
    content: contentB64,
    branch: GITHUB_DATA_BRANCH,
    ...(sha ? { sha } : {})
  };
  const putRes = await githubApi(`/repos/${GITHUB_REPO}/contents/data/${relEncoded}`, {
    method: 'PUT',
    body: JSON.stringify(body)
  });

  if (putRes.status === 409 && retryOnConflict) {
    githubDataStoreState.fileShas.delete(fileName);
    return pushFileToGitHub(fileName, false);
  }
  if (!putRes.ok) {
    throw new Error(`Push ${fileName} falló: HTTP ${putRes.status} ${putRes.json?.message || ''}`);
  }
  if (putRes.json?.content?.sha) {
    githubDataStoreState.fileShas.set(fileName, putRes.json.content.sha);
  }
  githubDataStoreState.lastSyncAt = new Date().toISOString();
  githubDataStoreState.lastError = null;
}

function scheduleGitHubSync(fileName, delayMs = 300) {
  if (!githubDataStoreState.enabled) return;
  const prevTimer = githubDataStoreState.timers.get(fileName);
  if (prevTimer) clearTimeout(prevTimer);

  const timer = setTimeout(() => {
    githubDataStoreState.timers.delete(fileName);
    const prevChain = githubDataStoreState.queues.get(fileName) || Promise.resolve();
    const nextChain = prevChain
      .then(() => pushFileToGitHub(fileName))
      .catch(err => {
        githubDataStoreState.lastError = `${fileName}: ${err.message}`;
        console.error(`⚠️ GitHub data-store sync (${fileName}):`, err.message);
      });
    githubDataStoreState.queues.set(fileName, nextChain);
  }, delayMs);
  githubDataStoreState.timers.set(fileName, timer);
}

async function initGitHubDataStore() {
  if (!githubDataStoreState.enabled) {
    console.log('ℹ️ GitHub data-store desactivado (configura GITHUB_TOKEN para activarlo).');
    return;
  }
  try {
    await ensureGitHubDataBranch();
    for (const fileName of GITHUB_SYNC_FILES) {
      await pullFileFromGitHub(fileName);
    }
    const citiesRes = await githubApi(`/repos/${GITHUB_REPO}/contents/data/cities?ref=${encodeURIComponent(GITHUB_DATA_BRANCH)}`);
    if (citiesRes.ok && Array.isArray(citiesRes.json)) {
      for (const item of citiesRes.json) {
        if (item?.type === 'file' && item.name?.endsWith('.json')) {
          await pullFileFromGitHub(`cities/${item.name}`);
        }
      }
    }
    const aportRes = await githubApi(`/repos/${GITHUB_REPO}/contents/data/aportaciones?ref=${encodeURIComponent(GITHUB_DATA_BRANCH)}`);
    if (aportRes.ok && Array.isArray(aportRes.json)) {
      for (const item of aportRes.json) {
        if (item?.type === 'file' && item.name?.endsWith('.json')) {
          await pullFileFromGitHub(`aportaciones/${item.name}`);
        }
      }
    }
    const aportImgRes = await githubApi(`/repos/${GITHUB_REPO}/contents/data/aportaciones/images?ref=${encodeURIComponent(GITHUB_DATA_BRANCH)}`);
    if (aportImgRes.ok && Array.isArray(aportImgRes.json)) {
      for (const item of aportImgRes.json) {
        if (item?.type === 'file' && /\.(jpe?g|png|webp|gif)$/i.test(item.name || '')) {
          await pullFileFromGitHub(`aportaciones/images/${item.name}`);
        }
      }
    }
    // Ejecutar migración automática de db.json si todavía contenía cityCache o appConfig
    loadAppConfig();
    loadDb();
    githubDataStoreState.initialized = true;
    githubDataStoreState.lastError = null;
    console.log(`☁️ GitHub data-store sincronizado (${GITHUB_REPO} @ ${GITHUB_DATA_BRANCH})`);
  } catch (err) {
    githubDataStoreState.lastError = err.message;
    console.error('⚠️ Error inicializando GitHub data-store:', err.message);
  }
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use((req, res, next) => {
  serverStats.totalRequests += 1;
  if (req.path.startsWith('/api/')) {
    serverStats.apiRequests += 1;
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/aportaciones-images', express.static(APORTACIONES_IMAGES_DIR, { maxAge: '7d' }));

const DEFAULT_DB = {
  appConfig: {
    projectName: 'go2enjoy.com',
    ownerEmail: '',
    googleClientId: DEFAULT_GOOGLE_CLIENT_ID,
    festivalUrls: [],
    activeCity: 'Zaragoza',
    cities: {
      Zaragoza: {
        name: 'Zaragoza',
        country: 'España',
        urls: [
          'https://vivezaragoza.es/'
        ]
      },
      Madrid: {
        name: 'Madrid',
        country: 'España',
        urls: [
          'https://www.esmadrid.com/agenda-madrid',
          'https://www.esmadrid.com/agenda-musica-madrid',
          'https://www.esmadrid.com/agenda-musicales',
          'https://madridenvivo.com/'
        ]
      },
      Barcelona: {
        name: 'Barcelona',
        country: 'España',
        urls: ['https://guia.barcelona.cat/es']
      }
    }
  },
  userProfile: {
    email: '',
    alias: '',
    avatar: '😎',
    avatarImage: '',
    hideAlias: false,
    hideEmail: false,
    politicalPhrase: '',
    politicalScale: null,
    religion: '',
    religionPractice: '',
    appearance: '',
    sexuality: '',
    seekingPerson: '',
    seekingRelation: '',
    photos: ['', '', ''],
    socialLinks: {
      instagram: '',
      tiktok: '',
      x: '',
      facebook: '',
      youtube: '',
      linkedin: '',
      web: ''
    },
    profileCalendar: [],
    selectedCountry: 'España',
    selectedCity: 'Zaragoza',
    preferences: {
      A: {
        showTypes: ['Conciertos', 'Teatro', 'Cine', 'Exposiciones'],
        selectedVenues: []
      }
    }
  },
  concertVenues: [],
  concertFestivals: [],
  theaterVenues: [],
  exhibitionVenues: [],
  calendarEvents: [],
  cityCache: {},
  lastUpdateMeta: null
};

function loadDb() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DB_PATH)) {
      fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2), 'utf8');
      return JSON.parse(JSON.stringify(DEFAULT_DB));
    }
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw);

    if (!parsed.userProfile?.preferences?.A?.showTypes) {
      parsed.userProfile = DEFAULT_DB.userProfile;
    } else {
      parsed.userProfile.preferences = {
        A: {
          showTypes: parsed.userProfile.preferences.A.showTypes
            .map(t => (t === 'Concierto' ? 'Conciertos' : t))
            .filter(t => VALID_SHOW_TYPES.includes(t)),
          selectedVenues: Array.isArray(parsed.userProfile.preferences.A.selectedVenues)
            ? parsed.userProfile.preferences.A.selectedVenues
            : []
        }
      };
      if (parsed.userProfile.preferences.A.showTypes.length === 0) {
        parsed.userProfile.preferences.A.showTypes = [...VALID_SHOW_TYPES];
      }
    }
    let needsCompactSave = false;
    if (parsed.cityCache && typeof parsed.cityCache === 'object' && Object.keys(parsed.cityCache).length > 0) {
      for (const [cityKey, entry] of Object.entries(parsed.cityCache)) {
        if (entry && Array.isArray(entry.events)) {
          saveCityCacheEntry(cityKey, entry);
        }
      }
      parsed.cityCache = {};
      needsCompactSave = true;
    }
    if (Array.isArray(parsed.calendarEvents) && parsed.calendarEvents.length > 0) {
      parsed.calendarEvents = [];
      parsed.concertVenues = [];
      parsed.concertFestivals = [];
      parsed.theaterVenues = [];
      parsed.exhibitionVenues = [];
      parsed.concertStyles = [];
      needsCompactSave = true;
    }
    if (parsed.appConfig) {
      if (!fs.existsSync(CONFIG_PATH)) {
        saveAppConfig(parsed.appConfig);
      }
      delete parsed.appConfig;
      needsCompactSave = true;
    }
    if (needsCompactSave) {
      saveDb(parsed);
    }
    return parsed;
  } catch (err) {
    console.error('Error loading DB, using default:', err.message);
    return JSON.parse(JSON.stringify(DEFAULT_DB));
  }
}

function saveDb(dbData) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(DB_PATH, JSON.stringify(dbData, null, 2), 'utf8');
  scheduleGitHubSync('db.json', 500);
}

function loadUserProfiles() {
  try {
    if (!fs.existsSync(USER_PROFILES_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(USER_PROFILES_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveUserProfiles(profiles) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(USER_PROFILES_PATH, JSON.stringify(profiles, null, 2), 'utf8');
  scheduleGitHubSync('user_profiles.json', 300);
}

function normalizeAppConfig(raw) {
  const base = JSON.parse(JSON.stringify(DEFAULT_DB.appConfig));
  if (!raw || typeof raw !== 'object') return base;
  const rawCities = raw.cities && typeof raw.cities === 'object' ? raw.cities : base.cities;
  const normalizedCities = {};
  for (const [k, v] of Object.entries(rawCities)) {
    if (!v || typeof v !== 'object') continue;
    const cityName = String(v.name || k).trim() || k;
    normalizedCities[cityName] = {
      name: cityName,
      country: String(v.country || '').trim() || 'España',
      urls: Array.isArray(v.urls) ? v.urls : []
    };
  }
  return {
    ...base,
    ...raw,
    googleClientId: raw.googleClientId || base.googleClientId,
    festivalUrls: Array.isArray(raw.festivalUrls) ? raw.festivalUrls : base.festivalUrls,
    activeCity: raw.activeCity || base.activeCity,
    cities: normalizedCities
  };
}

function saveAppConfig(appConfig) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const normalized = normalizeAppConfig(appConfig);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(normalized, null, 2), 'utf8');
  scheduleGitHubSync('config.json', 300);
  return normalized;
}

function loadAppConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      return normalizeAppConfig(parsed);
    }
    // Migración automática desde db.json si config.json aún no existe
    if (fs.existsSync(DB_PATH)) {
      const dbParsed = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
      if (dbParsed?.appConfig && typeof dbParsed.appConfig === 'object') {
        return saveAppConfig(dbParsed.appConfig);
      }
    }
  } catch (err) {
    console.error('Error loading config.json, using default:', err.message);
  }
  return normalizeAppConfig(null);
}

function getCitySlug(cityName) {
  const normalized = String(cityName || 'unknown')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || 'unknown';
}

function getCityCacheRelPath(cityName) {
  return `cities/${getCitySlug(cityName)}.json`;
}

function saveCityCacheEntry(cityName, entry) {
  if (!cityName || !entry) return;
  if (!fs.existsSync(CITIES_DIR)) {
    fs.mkdirSync(CITIES_DIR, { recursive: true });
  }
  const rel = getCityCacheRelPath(cityName);
  const payload = { city: cityName, ...entry };
  fs.writeFileSync(path.join(DATA_DIR, rel), JSON.stringify(payload, null, 2), 'utf8');
  scheduleGitHubSync(rel, 400);
}

function loadCityCacheEntry(cityName) {
  if (!cityName) return null;
  try {
    const full = path.join(DATA_DIR, getCityCacheRelPath(cityName));
    if (!fs.existsSync(full)) return null;
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    return null;
  }
}

function loadAllCityCaches() {
  const out = {};
  try {
    if (!fs.existsSync(CITIES_DIR)) return out;
    for (const file of fs.readdirSync(CITIES_DIR)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(CITIES_DIR, file), 'utf8'));
        const cityKey = parsed?.city || parsed?.meta?.city || file.replace(/\.json$/i, '');
        if (cityKey) out[cityKey] = parsed;
      } catch {}
    }
  } catch {}
  return out;
}

function getCityAportacionesFileName(cityName) {
  const safeCity = String(cityName || 'Zaragoza').trim().replace(/[\\/:*?"<>|]/g, '_') || 'Zaragoza';
  return `${safeCity}Aportaciones.json`;
}

function getCityAportacionesRelPath(cityName) {
  return `aportaciones/${getCityAportacionesFileName(cityName)}`;
}

function normalizeTextSimple(str) {
  return String(str || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function buildAportacionEventObject(input, existing = null) {
  const city = String(input.city || existing?.city || 'Zaragoza').trim() || 'Zaragoza';
  const title = String(input.title || existing?.title || '').trim();
  const subType = VALID_SHOW_TYPES.includes(input.subType) ? input.subType : (existing?.subType || 'Conciertos');
  const musicStyle = String(input.musicStyle ?? existing?.musicStyle ?? '').trim();
  const venue = String(input.venue || existing?.venue || '').trim();
  const date = String(input.date || existing?.date || '').trim();
  const time = String(input.time || existing?.time || '20:00').trim();
  const price = String(input.price ?? existing?.price ?? '').trim() || 'Por confirmar';
  const submittedBy = String(input.submittedBy || existing?.submittedBy || 'Usuario').trim() || 'Usuario';
  const submittedByEmail = String(input.submittedByEmail || existing?.submittedByEmail || '').trim().toLowerCase();
  const vMeta = resolveVenueTagAndColor(venue, city);
  const sMeta = subType === 'Conciertos' ? resolveStyleTagAndColor(musicStyle) : { styleTag: '', styleColor: '' };
  const contributionLabel = `Aportacion ${submittedBy}`;
  return {
    id: existing?.id || `aport-${crypto.randomBytes(6).toString('hex')}`,
    title,
    artistName: title,
    subType,
    musicStyle: subType === 'Conciertos' ? (musicStyle || 'Sin especificar') : musicStyle,
    styleTag: sMeta.styleTag || '',
    styleColor: sMeta.styleColor || '',
    venue: vMeta.venueName || venue,
    venueTag: vMeta.venueTag || venue.toUpperCase().slice(0, 18),
    venueColor: vMeta.venueColor || '#6366f1',
    date,
    time,
    city,
    price,
    isFree: isFreeEventPrice(price, title),
    imageUrl: String(input.imageUrl ?? existing?.imageUrl ?? '').trim(),
    url: '',
    section: 'A',
    isContribution: true,
    contributionLabel,
    sourceName: contributionLabel,
    submittedBy,
    submittedByEmail,
    submittedAt: existing?.submittedAt || new Date().toISOString()
  };
}

function saveAportacionImageDataUrl(imageDataUrl, eventId) {
  const raw = String(imageDataUrl || '').trim();
  if (!raw) return '';
  const m = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) {
    throw new Error('Formato de imagen no válido (usa JPG, PNG o WebP).');
  }
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (buf.length > 900 * 1024) {
    throw new Error('La imagen supera el máximo permitido (900 KB).');
  }
  if (!fs.existsSync(APORTACIONES_IMAGES_DIR)) {
    fs.mkdirSync(APORTACIONES_IMAGES_DIR, { recursive: true });
  }
  const fileName = `${eventId}.${ext}`;
  const fullPath = path.join(APORTACIONES_IMAGES_DIR, fileName);
  fs.writeFileSync(fullPath, buf);
  scheduleGitHubSync(`aportaciones/images/${fileName}`, 300);
  return `/aportaciones-images/${fileName}`;
}

function deleteAportacionImageByPath(imageUrl) {
  const urlStr = String(imageUrl || '').trim();
  if (!urlStr.startsWith('/aportaciones-images/')) return;
  const base = path.basename(urlStr);
  if (!base || base.includes('..')) return;
  const full = path.join(APORTACIONES_IMAGES_DIR, base);
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {}
}

function loadCityAportaciones(cityName) {
  const cleanCity = String(cityName || '').trim();
  if (!cleanCity) return { city: '', events: [] };
  try {
    const full = path.join(DATA_DIR, getCityAportacionesRelPath(cleanCity));
    if (!fs.existsSync(full)) return { city: cleanCity, events: [] };
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    const rawEvents = Array.isArray(parsed?.events) ? parsed.events : [];
    const todayYMD = formatDateYMD(new Date());
    const activeEvents = [];
    for (const ev of rawEvents) {
      if (!ev?.date || ev.date >= todayYMD) {
        activeEvents.push(ev);
      } else {
        deleteAportacionImageByPath(ev.imageUrl);
      }
    }
    const resolvedCity = parsed?.city || cleanCity;
    if (activeEvents.length !== rawEvents.length) {
      saveCityAportaciones(resolvedCity, { city: resolvedCity, events: activeEvents });
    }
    return {
      city: resolvedCity,
      events: activeEvents
    };
  } catch {
    return { city: cleanCity, events: [] };
  }
}

function saveCityAportaciones(cityName, data) {
  const cleanCity = String(cityName || '').trim();
  if (!cleanCity) return;
  if (!fs.existsSync(APORTACIONES_DIR)) {
    fs.mkdirSync(APORTACIONES_DIR, { recursive: true });
  }
  const rel = getCityAportacionesRelPath(cleanCity);
  const payload = {
    city: cleanCity,
    updatedAt: new Date().toISOString(),
    events: Array.isArray(data?.events) ? data.events : []
  };
  fs.writeFileSync(path.join(DATA_DIR, rel), JSON.stringify(payload, null, 2), 'utf8');
  scheduleGitHubSync(rel, 300);
}

function loadAllAportaciones() {
  const all = [];
  const todayYMD = formatDateYMD(new Date());
  try {
    if (!fs.existsSync(APORTACIONES_DIR)) return all;
    for (const file of fs.readdirSync(APORTACIONES_DIR)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(APORTACIONES_DIR, file), 'utf8'));
        const city = parsed?.city || file.replace(/Aportaciones\.json$/i, '');
        const rawList = Array.isArray(parsed?.events) ? parsed.events : [];
        const activeList = rawList.filter(ev => !ev?.date || ev.date >= todayYMD);
        if (activeList.length !== rawList.length) {
          saveCityAportaciones(city, { city, events: activeList });
        }
        for (const ev of activeList) {
          all.push({ ...ev, city: ev.city || city, _file: file });
        }
      } catch {}
    }
  } catch {}
  return all.sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
}

function mergeEntryWithAportaciones(cityName, entry) {
  const base = entry && typeof entry === 'object' ? entry : { events: [] };
  const baseEvents = (Array.isArray(base.events) ? base.events : []).map(ev => ({
    ...ev,
    isFree: typeof ev.isFree === 'boolean' ? ev.isFree : isFreeEventPrice(ev.price, ev.title)
  }));
  const aport = loadCityAportaciones(cityName);
  const todayYMD = formatDateYMD(new Date());
  const validAport = (aport.events || []).filter(ev => ev?.date && ev.date >= todayYMD);
  if (validAport.length === 0) return { ...base, events: baseEvents };

  const seenKeys = new Set(baseEvents.map(ev => `${ev.date}|${normalizeTextSimple(ev.title).slice(0, 40)}`));
  let addedAny = false;
  for (const ev of validAport) {
    const key = `${ev.date}|${normalizeTextSimple(ev.title).slice(0, 40)}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    baseEvents.push(buildAportacionEventObject(ev, ev));
    addedAny = true;
  }
  if (!addedAny) return base;

  baseEvents.sort((a, b) => `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`));
  return {
    ...base,
    events: baseEvents,
    concertVenues: extractConcertVenuesCatalog(baseEvents),
    theaterVenues: extractTheaterVenuesCatalog(baseEvents),
    exhibitionVenues: extractExhibitionVenuesCatalog(baseEvents),
    concertStyles: extractConcertStylesCatalog(baseEvents)
  };
}

// GET full state (without leaking any user's personal profile)
app.get('/api/state', (req, res) => {
  const db = loadDb();
  const appConfig = loadAppConfig();
  const cityCache = loadAllCityCaches();
  const activeCity = db.userProfile?.selectedCity || appConfig.activeCity || 'Zaragoza';
  const rawActiveEntry = cityCache[activeCity] || loadCityCacheEntry(activeCity);
  const activeEntry = mergeEntryWithAportaciones(activeCity, rawActiveEntry);

  res.json({
    ...db,
    appConfig,
    cityCache,
    calendarEvents: activeEntry?.events || db.calendarEvents || [],
    concertVenues: activeEntry?.concertVenues || db.concertVenues || [],
    concertFestivals: activeEntry?.concertFestivals || db.concertFestivals || [],
    theaterVenues: activeEntry?.theaterVenues || db.theaterVenues || [],
    exhibitionVenues: activeEntry?.exhibitionVenues || db.exhibitionVenues || [],
    concertStyles: activeEntry?.concertStyles || db.concertStyles || [],
    lastUpdateMeta: activeEntry?.meta || db.lastUpdateMeta || null,
    userProfile: {
      ...DEFAULT_DB.userProfile,
      selectedCountry: appConfig.cities?.[activeCity]?.country || db.userProfile?.selectedCountry || 'España',
      selectedCity: activeCity,
      preferences: db.userProfile?.preferences || DEFAULT_DB.userProfile.preferences
    }
  });
});

// PUT Part 1: App Configuration (solo Admin)
app.put('/api/app-config', requireAdmin, (req, res) => {
  const appConfig = loadAppConfig();
  const { activeCity, cities } = req.body;
  if (activeCity) appConfig.activeCity = activeCity;
  if (cities && typeof cities === 'object') {
    appConfig.cities = cities;
  }
  const saved = saveAppConfig(appConfig);
  res.json({ ok: true, appConfig: saved });
});

// POST add or update a single city (solo Admin)
app.post('/api/app-config/city', requireAdmin, (req, res) => {
  const appConfig = loadAppConfig();
  const { name, country, urls, colorThreshold, customVenueColors } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'El nombre de la ciudad es obligatorio' });
  }
  const cleanName = name.trim();
  const cleanCountry = String(country || '').trim() || 'España';
  const cleanUrls = Array.isArray(urls)
    ? urls.map(u => u.trim()).filter(Boolean)
    : String(urls || '').split('\n').map(u => u.trim()).filter(Boolean);

  const prevCity = appConfig.cities[cleanName] || {};
  const parsedThreshold = Number(colorThreshold);
  const cleanThreshold = Number.isFinite(parsedThreshold) && parsedThreshold >= 1
    ? Math.min(200, Math.round(parsedThreshold))
    : (Number(prevCity.colorThreshold) || 10);

  let cleanCustomColors = prevCity.customVenueColors && typeof prevCity.customVenueColors === 'object'
    ? { ...prevCity.customVenueColors }
    : {};
  if (customVenueColors && typeof customVenueColors === 'object') {
    cleanCustomColors = {};
    for (const [tag, hex] of Object.entries(customVenueColors)) {
      const t = String(tag || '').trim();
      const h = String(hex || '').trim();
      if (t && /^#[0-9a-f]{6}$/i.test(h)) {
        cleanCustomColors[t] = h;
      }
    }
  }

  appConfig.cities[cleanName] = {
    name: cleanName,
    country: cleanCountry,
    urls: cleanUrls,
    colorThreshold: cleanThreshold,
    customVenueColors: cleanCustomColors
  };
  const saved = saveAppConfig(appConfig);
  res.json({ ok: true, city: saved.cities[cleanName], appConfig: saved });
});

app.post('/api/admin/city/reapply-colors', requireAdmin, (req, res) => {
  const cityName = String(req.body?.city || '').trim();
  if (!cityName) return res.status(400).json({ ok: false, error: 'Ciudad requerida' });
  const appConfig = loadAppConfig();
  const cfg = appConfig.cities?.[cityName] || {};
  const entry = loadCityCacheEntry(cityName);
  if (!entry || !Array.isArray(entry.events)) {
    return res.status(404).json({ ok: false, error: `No hay caché generada para ${cityName}.` });
  }
  assignConcertVenueColorsByVolume(entry.events, {
    colorThreshold: cfg.colorThreshold,
    customVenueColors: cfg.customVenueColors,
    concertVenues: entry.concertVenues
  });
  saveCityCacheEntry(cityName, entry);
  res.json({ ok: true, city: cityName, concertVenues: entry.concertVenues || [] });
});

// PUT General Festival URLs (solo Admin)
app.put('/api/app-config/festivals', requireAdmin, (req, res) => {
  const appConfig = loadAppConfig();
  const raw = req.body?.festivalUrls;
  const cleanUrls = Array.isArray(raw)
    ? raw.map(u => String(u || '').trim()).filter(Boolean)
    : String(raw || '').split('\n').map(u => u.trim()).filter(Boolean);
  appConfig.festivalUrls = cleanUrls;
  const saved = saveAppConfig(appConfig);
  res.json({ ok: true, festivalUrls: saved.festivalUrls, appConfig: saved });
});

// PUT Google Client ID for Google Drive OAuth (solo Admin)
app.put('/api/app-config/google-client-id', requireAdmin, (req, res) => {
  const appConfig = loadAppConfig();
  appConfig.googleClientId = String(req.body?.googleClientId || '').trim();
  const saved = saveAppConfig(appConfig);
  res.json({ ok: true, googleClientId: saved.googleClientId, appConfig: saved });
});

// POST Restore daily cache loaded from Google Drive (1 single file go2enjoy_cache.json)
app.post('/api/cache/restore', (req, res) => {
  const db = loadDb();
  const { city, entry } = req.body || {};
  if (!city || !entry || !Array.isArray(entry.events)) {
    return res.status(400).json({ ok: false, error: 'Datos de caché inválidos' });
  }
  saveCityCacheEntry(city, entry);
  db.lastUpdateMeta = entry.meta || null;
  saveDb(db);
  res.json({ ok: true });
});

function getMadridTodayYMD() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Madrid',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date()); // "YYYY-MM-DD"
}

function filterNonPastProfileCalendar(list) {
  if (!Array.isArray(list)) return [];
  const todayYMD = getMadridTodayYMD();
  return list.filter(item => {
    if (!item) return false;
    const d = String(item.date || item.rangeEnd || '').trim();
    return Boolean(d) && d >= todayYMD;
  });
}

function sanitizeProfileCalendarResponse(profile) {
  if (!profile) return null;
  return {
    ...profile,
    profileCalendar: filterNonPastProfileCalendar(profile.profileCalendar)
  };
}

function getClientIp(req) {
  const fwd = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req?.socket?.remoteAddress || 'unknown';
}

function loadAccessLogs() {
  try {
    if (!fs.existsSync(ACCESS_LOGS_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(ACCESS_LOGS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function recordAccessLog({ type, email = '', city = '', detail = '', req = null }) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const logs = loadAccessLogs();
    const now = new Date();
    const madridTime = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Madrid',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(now);
    logs.unshift({
      timestamp: now.toISOString(),
      madridTime,
      type: String(type || 'activity'),
      email: String(email || '').trim().toLowerCase(),
      city: String(city || '').trim(),
      ip: req ? getClientIp(req) : '',
      userAgent: req ? String(req.headers['user-agent'] || '').slice(0, 120) : '',
      detail: String(detail || '').slice(0, 200)
    });
    fs.writeFileSync(ACCESS_LOGS_PATH, JSON.stringify(logs.slice(0, 300), null, 2), 'utf8');
    scheduleGitHubSync('access_logs.json', 15000);
  } catch {}
}

// POST Google User Login (returns isolated profile for that email if any)
app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'Introduce un correo de Google / Gmail válido' });
  }
  const profiles = loadUserProfiles();
  recordAccessLog({ type: 'login', email, city: profiles[email]?.selectedCity || '', detail: 'Inicio de sesión usuario', req });
  res.json({ ok: true, email, userProfile: sanitizeProfileCalendarResponse(profiles[email]) });
});

// GET isolated profile by email
app.get('/api/user-profile', (req, res) => {
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!email) return res.json({ ok: true, userProfile: null });
  const profiles = loadUserProfiles();
  res.json({ ok: true, userProfile: sanitizeProfileCalendarResponse(profiles[email]) });
});

// PUT Part 2: User Preferences & Isolated Profile by email
app.put('/api/user-profile', (req, res) => {
  const db = loadDb();
  const {
    selectedCity,
    preferences,
    email,
    alias,
    avatar,
    avatarImage,
    politicalPhrase,
    politicalScale,
    religion,
    religionPractice,
    appearance,
    sexuality,
    seekingPerson,
    seekingRelation,
    photos,
    isArtist,
    artistProfile,
    socialLinks,
    profileCalendar
  } = req.body;
  if (selectedCity) db.userProfile.selectedCity = selectedCity;
  if (preferences?.A) {
    db.userProfile.preferences = {
      A: {
        showTypes: (preferences.A.showTypes || VALID_SHOW_TYPES).filter(t => VALID_SHOW_TYPES.includes(t)),
        selectedVenues: Array.isArray(preferences.A.selectedVenues) ? preferences.A.selectedVenues : []
      }
    };
  }
  saveDb(db);

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  let savedProfile = null;
  if (normalizedEmail) {
    const profiles = loadUserProfiles();
    const target = profiles[normalizedEmail] || { ...DEFAULT_DB.userProfile, email: normalizedEmail };
    target.email = normalizedEmail;
    if (typeof selectedCity === 'string' && selectedCity.trim()) target.selectedCity = selectedCity.trim();
    if (typeof alias === 'string') target.alias = alias.trim();
    if (typeof avatar === 'string' && avatar.trim()) target.avatar = avatar.trim();
    if (typeof avatarImage === 'string') target.avatarImage = avatarImage;
    if (typeof politicalPhrase === 'string') target.politicalPhrase = politicalPhrase.trim();
    if (politicalScale === null || (Number.isInteger(Number(politicalScale)) && Number(politicalScale) >= 1 && Number(politicalScale) <= 5)) {
      target.politicalScale = politicalScale === null ? null : Number(politicalScale);
    }
    if (typeof religion === 'string') target.religion = religion.trim();
    if (typeof religionPractice === 'string') target.religionPractice = religionPractice.trim();
    if (typeof appearance === 'string') target.appearance = appearance.trim();
    if (typeof sexuality === 'string') target.sexuality = sexuality.trim();
    else if (Array.isArray(sexuality)) target.sexuality = sexuality[0] ? String(sexuality[0]) : '';
    if (typeof seekingPerson === 'string') target.seekingPerson = seekingPerson.trim();
    else if (Array.isArray(seekingPerson)) target.seekingPerson = seekingPerson[0] ? String(seekingPerson[0]) : '';
    if (typeof seekingRelation === 'string') target.seekingRelation = seekingRelation.trim();
    else if (Array.isArray(seekingRelation)) target.seekingRelation = seekingRelation[0] ? String(seekingRelation[0]) : '';
    if (Array.isArray(photos)) {
      target.photos = [0, 1, 2].map(i => (typeof photos[i] === 'string' ? photos[i] : ''));
    }
    if (typeof isArtist === 'boolean') target.isArtist = isArtist;
    if (artistProfile && typeof artistProfile === 'object') {
      const validCats = ['Conciertos', 'Teatro', 'Cine', 'Exposiciones'];
      const cat = String(artistProfile.category || '').trim();
      const rawBanners = Array.isArray(artistProfile.banners) ? artistProfile.banners : [];
      const rawPerfs = Array.isArray(artistProfile.performances) ? artistProfile.performances : [];
      target.artistProfile = {
        category: validCats.includes(cat) ? cat : '',
        name: String(artistProfile.name || '').trim().slice(0, 80),
        banners: [0, 1, 2].map(i => (typeof rawBanners[i] === 'string' ? rawBanners[i] : '')),
        performances: rawPerfs
          .filter(p => p && typeof p === 'object')
          .map(p => ({
            date: String(p.date || '').trim().slice(0, 20),
            time: String(p.time || '').trim().slice(0, 10),
            city: String(p.city || '').trim().slice(0, 60),
            venue: String(p.venue || '').trim().slice(0, 80)
          }))
          .filter(p => p.date || p.venue || p.city)
      };
    }
    if (socialLinks && typeof socialLinks === 'object') {
      target.socialLinks = {
        instagram: String(socialLinks.instagram || '').trim(),
        tiktok: String(socialLinks.tiktok || '').trim(),
        x: String(socialLinks.x || '').trim(),
        facebook: String(socialLinks.facebook || '').trim(),
        youtube: String(socialLinks.youtube || '').trim(),
        linkedin: String(socialLinks.linkedin || '').trim(),
        web: String(socialLinks.web || '').trim()
      };
    }
    if (Array.isArray(profileCalendar)) {
      target.profileCalendar = filterNonPastProfileCalendar(profileCalendar);
    }
    profiles[normalizedEmail] = target;
    saveUserProfiles(profiles);
    savedProfile = target;
    recordAccessLog({
      type: 'profile_save',
      email: normalizedEmail,
      city: target.selectedCity || '',
      detail: `Perfil actualizado (${Array.isArray(target.profileCalendar) ? target.profileCalendar.length : 0} apuntes)`,
      req
    });
  }

  res.json({ ok: true, userProfile: savedProfile || db.userProfile });
});

function loadSharedAttendance() {
  try {
    if (!fs.existsSync(SHARED_ATTENDANCE_PATH)) {
      return { events: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(SHARED_ATTENDANCE_PATH, 'utf8'));
    if (!parsed || typeof parsed.events !== 'object') return { events: {} };
    let changed = false;
    for (const [k, arr] of Object.entries(parsed.events)) {
      if (!Array.isArray(arr) || arr.length === 0) {
        delete parsed.events[k];
        changed = true;
        continue;
      }
      const kept = arr.filter(item => item && item.userId && !String(item.userId).startsWith('anon_'));
      if (kept.length !== arr.length) {
        changed = true;
        if (kept.length === 0) delete parsed.events[k];
        else parsed.events[k] = kept;
      }
    }
    if (changed) saveSharedAttendance(parsed);
    return parsed;
  } catch {
    return { events: {} };
  }
}

function saveSharedAttendance(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(SHARED_ATTENDANCE_PATH, JSON.stringify(data, null, 2), 'utf8');
  scheduleGitHubSync('shared_attendance.json', 300);
}

function sanitizeAttendeeForPublic(item) {
  if (!item || typeof item !== 'object') return item;
  const rawUid = String(item.userId || '').trim();
  const publicId = rawUid.startsWith('email:')
    ? computePublicUserId(rawUid.slice(6))
    : (rawUid.startsWith('u_') ? rawUid : (item.publicId || rawUid));
  return {
    ...item,
    userId: publicId,
    publicId
  };
}

function deduplicateSanitizedAttendees(rawList) {
  const seen = new Map();
  for (const item of rawList) {
    const clean = sanitizeAttendeeForPublic(item);
    if (!clean || !clean.publicId) continue;
    seen.set(clean.publicId, clean);
  }
  return Array.from(seen.values());
}

// GET public attendees for an event
app.get('/api/events/attendance', (req, res) => {
  const eventKey = String(req.query.key || '').trim();
  if (!eventKey) {
    return res.json({ ok: true, attendees: [] });
  }
  const store = loadSharedAttendance();
  const rawList = Array.isArray(store.events[eventKey]) ? store.events[eventKey] : [];
  res.json({ ok: true, attendees: deduplicateSanitizedAttendees(rawList) });
});

// PUT publish/update public attendance for an event (requiere sesión Google verificada)
app.put('/api/events/attendance', requireVerifiedGoogleUser, (req, res) => {
  const eventKey = String(req.body?.eventKey || '').trim();
  const userId = `email:${req.verifiedEmail}`;
  const chosenDate = String(req.body?.chosenDate || '').trim();
  const profile = req.body?.profile && typeof req.body.profile === 'object' ? req.body.profile : null;

  if (!eventKey || !profile) {
    return res.status(400).json({ ok: false, error: 'eventKey y profile son obligatorios' });
  }

  const store = loadSharedAttendance();
  if (!Array.isArray(store.events[eventKey])) {
    store.events[eventKey] = [];
  }
  const list = store.events[eventKey];
  const incomingPub = req.publicId;
  const entry = {
    userId,
    chosenDate,
    updatedAt: new Date().toISOString(),
    profile
  };
  const existingIdx = list.findIndex(item => {
    const p = sanitizeAttendeeForPublic(item)?.publicId;
    return item.userId === userId || (incomingPub && p === incomingPub);
  });
  if (existingIdx >= 0) {
    list[existingIdx] = entry;
  } else {
    list.push(entry);
  }
  saveSharedAttendance(store);
  res.json({ ok: true, attendees: deduplicateSanitizedAttendees(list) });
});

// DELETE remove public attendance for an event (requiere sesión Google verificada)
app.delete('/api/events/attendance', requireVerifiedGoogleUser, (req, res) => {
  const eventKey = String(req.body?.eventKey || '').trim();
  const userId = `email:${req.verifiedEmail}`;
  if (!eventKey) {
    return res.status(400).json({ ok: false, error: 'eventKey es obligatorio' });
  }
  const store = loadSharedAttendance();
  const list = Array.isArray(store.events[eventKey]) ? store.events[eventKey] : [];
  const targetPub = req.publicId;
  store.events[eventKey] = list.filter(item => {
    const p = sanitizeAttendeeForPublic(item)?.publicId;
    return item.userId !== userId && (!targetPub || p !== targetPub);
  });
  if (store.events[eventKey].length === 0) {
    delete store.events[eventKey];
  }
  saveSharedAttendance(store);
  res.json({ ok: true, attendees: deduplicateSanitizedAttendees(store.events[eventKey] || []) });
});

// =========================================================================
// AMISTAD SEGURA (BUZÓN TEMPORAL EN SERVIDOR -> CARPETA AMIGOS/ EN DRIVE)
// =========================================================================
let cachedSocialSecret = String(process.env.SOCIAL_HMAC_SECRET || '').trim();
const googleAccessTokenCache = new Map();

function getSocialHmacSecret() {
  if (cachedSocialSecret) return cachedSocialSecret;
  const cfg = loadAppConfig();
  if (cfg.socialHmacSecret) {
    cachedSocialSecret = cfg.socialHmacSecret;
    return cachedSocialSecret;
  }
  cachedSocialSecret = crypto.randomBytes(32).toString('hex');
  cfg.socialHmacSecret = cachedSocialSecret;
  saveAppConfig(cfg);
  return cachedSocialSecret;
}

function computePublicUserId(email) {
  const norm = String(email || '').trim().toLowerCase();
  if (!norm) return '';
  const digest = crypto.createHmac('sha256', getSocialHmacSecret()).update(norm).digest('hex');
  return `u_${digest.slice(0, 16)}`;
}

async function verifyGoogleAccessToken(accessToken) {
  const token = String(accessToken || '').trim();
  if (!token) return null;
  const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
  const cached = googleAccessTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  try {
    let email = '';
    let emailVerified = false;
    let expSec = 0;

    const res = await fetch(`https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(token)}`);
    if (res.ok) {
      const info = await res.json();
      email = String(info.email || '').trim().toLowerCase();
      emailVerified = info.email_verified === true || info.email_verified === 'true';
      expSec = Number(info.exp || 0);
    }

    if (!email || !emailVerified) {
      const driveRes = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (driveRes.ok) {
        const driveInfo = await driveRes.json();
        const driveEmail = String(driveInfo?.user?.emailAddress || '').trim().toLowerCase();
        if (driveEmail) {
          email = driveEmail;
          emailVerified = true;
        }
      }
    }

    if (!email || !emailVerified) return null;

    const ttlMs = expSec ? Math.min(Math.max(expSec * 1000 - Date.now(), 0), 5 * 60 * 1000) : 5 * 60 * 1000;
    const data = { email, publicId: computePublicUserId(email) };
    if (ttlMs > 5000) {
      googleAccessTokenCache.set(cacheKey, { data, expiresAt: Date.now() + ttlMs });
    }
    return data;
  } catch {
    return null;
  }
}

async function requireVerifiedGoogleUser(req, res, next) {
  const auth = String(req.headers.authorization || '').trim();
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ ok: false, error: 'Se requiere sesión de Google conectada (token)' });
  }
  const verified = await verifyGoogleAccessToken(token);
  if (!verified) {
    return res.status(401).json({ ok: false, error: 'Token de Google inválido o caducado. Reconecta Drive.' });
  }
  req.verifiedEmail = verified.email;
  req.publicId = verified.publicId;
  next();
}

function loadSocialMailbox() {
  try {
    if (!fs.existsSync(SOCIAL_MAILBOX_PATH)) {
      return { friendRequests: [], friendResolutions: [], messages: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(SOCIAL_MAILBOX_PATH, 'utf8'));
    return {
      friendRequests: Array.isArray(parsed?.friendRequests) ? parsed.friendRequests : [],
      friendResolutions: Array.isArray(parsed?.friendResolutions) ? parsed.friendResolutions : [],
      messages: Array.isArray(parsed?.messages) ? parsed.messages : []
    };
  } catch {
    return { friendRequests: [], friendResolutions: [], messages: [] };
  }
}

function saveSocialMailbox(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(SOCIAL_MAILBOX_PATH, JSON.stringify(data, null, 2), 'utf8');
  scheduleGitHubSync('social_mailbox.json', 300);
}

app.get('/api/social/inbox', requireVerifiedGoogleUser, (req, res) => {
  const box = loadSocialMailbox();
  const myId = req.publicId;
  const incomingRequests = box.friendRequests.filter(r => r.toId === myId);
  const outgoingRequestIds = box.friendRequests.filter(r => r.fromId === myId).map(r => r.toId);
  const resolutions = box.friendResolutions.filter(r => r.forId === myId);
  const messages = box.messages.filter(m => m.toId === myId);
  const resaleStore = loadTicketResales();
  const activeResaleIds = (resaleStore.listings || []).filter(l => l.status === 'active').map(l => l.id);
  res.json({
    ok: true,
    publicId: myId,
    incomingRequests,
    outgoingRequestIds,
    resolutions,
    messages,
    activeResaleIds
  });
});

app.post('/api/social/friend-request', requireVerifiedGoogleUser, (req, res) => {
  const fromId = req.publicId;
  const toId = String(req.body?.toId || '').trim();
  if (!toId || !toId.startsWith('u_')) {
    return res.status(400).json({ ok: false, error: 'Destinatario inválido' });
  }
  if (toId === fromId) {
    return res.status(400).json({ ok: false, error: 'No puedes enviarte solicitud a ti mismo' });
  }

  const box = loadSocialMailbox();
  const existing = box.friendRequests.find(r => r.fromId === fromId && r.toId === toId);
  if (existing) {
    return res.json({ ok: true, alreadySent: true, request: existing });
  }

  const request = {
    id: `fr_${crypto.randomBytes(8).toString('hex')}`,
    fromId,
    toId,
    fromAlias: String(req.body?.fromAlias || 'Usuario').trim().slice(0, 60),
    fromAvatar: String(req.body?.fromAvatar || '😎').trim().slice(0, 12),
    fromAvatarImage: String(req.body?.fromAvatarImage || '').trim().slice(0, 500),
    fromProfilePreview: req.body?.fromProfilePreview && typeof req.body.fromProfilePreview === 'object'
      ? req.body.fromProfilePreview
      : {},
    eventKey: String(req.body?.eventKey || '').trim().slice(0, 180),
    eventTitle: String(req.body?.eventTitle || '').trim().slice(0, 140),
    createdAt: new Date().toISOString()
  };

  box.friendRequests.push(request);
  saveSocialMailbox(box);
  res.json({ ok: true, request });
});

app.post('/api/social/friend-cancel', requireVerifiedGoogleUser, (req, res) => {
  const fromId = req.publicId;
  const toId = String(req.body?.toId || '').trim();
  if (!toId) {
    return res.status(400).json({ ok: false, error: 'toId es obligatorio' });
  }
  const box = loadSocialMailbox();
  box.friendRequests = box.friendRequests.filter(r => !(r.fromId === fromId && r.toId === toId));
  saveSocialMailbox(box);
  res.json({ ok: true });
});

app.post('/api/social/friend-respond', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const requestId = String(req.body?.requestId || '').trim();
  const action = String(req.body?.action || '').trim();
  if (!requestId || !['accept', 'reject'].includes(action)) {
    return res.status(400).json({ ok: false, error: 'requestId y action (accept/reject) son obligatorios' });
  }

  const box = loadSocialMailbox();
  const idx = box.friendRequests.findIndex(r => r.id === requestId && r.toId === myId);
  if (idx < 0) {
    return res.status(404).json({ ok: false, error: 'Solicitud no encontrada' });
  }

  const reqItem = box.friendRequests[idx];
  box.friendRequests.splice(idx, 1);
  // Limpiar si hubiera una solicitud cruzada inversa
  box.friendRequests = box.friendRequests.filter(r => !(r.fromId === myId && r.toId === reqItem.fromId));

  let acceptedFriend = null;
  const responderAlias = String(req.body?.responderAlias || 'Usuario').trim().slice(0, 60);
  const responderAvatar = String(req.body?.responderAvatar || '😎').trim().slice(0, 12);
  const responderAvatarImage = String(req.body?.responderAvatarImage || '').trim().slice(0, 500);
  const responderProfilePreview = req.body?.responderProfilePreview && typeof req.body.responderProfilePreview === 'object'
    ? req.body.responderProfilePreview
    : {};

  const nowIso = new Date().toISOString();
  if (action === 'accept') {
    acceptedFriend = {
      friendId: reqItem.fromId,
      alias: reqItem.fromAlias,
      avatar: reqItem.fromAvatar,
      avatarImage: reqItem.fromAvatarImage || '',
      profilePreview: reqItem.fromProfilePreview || {},
      eventTitle: reqItem.eventTitle || '',
      connectedAt: nowIso
    };
  }

  // Dejar resolución temporal para que quien envió la solicitud la recoja (y se borre del servidor)
  box.friendResolutions.push({
    id: `fres_${crypto.randomBytes(8).toString('hex')}`,
    forId: reqItem.fromId,
    fromId: myId,
    action,
    friendData: {
      friendId: myId,
      alias: responderAlias,
      avatar: responderAvatar,
      avatarImage: responderAvatarImage,
      profilePreview: action === 'accept' ? responderProfilePreview : {},
      eventTitle: reqItem.eventTitle || '',
      connectedAt: nowIso
    },
    createdAt: nowIso
  });

  saveSocialMailbox(box);
  res.json({ ok: true, action, acceptedFriend });
});

app.post('/api/social/resolutions-ack', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const ids = Array.isArray(req.body?.resolutionIds) ? req.body.resolutionIds : [];
  if (ids.length === 0) return res.json({ ok: true });
  const idSet = new Set(ids.map(String));
  const box = loadSocialMailbox();
  box.friendResolutions = box.friendResolutions.filter(r => !(r.forId === myId && idSet.has(r.id)));
  saveSocialMailbox(box);
  res.json({ ok: true });
});

app.post('/api/social/friend-remove', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const friendId = String(req.body?.friendId || '').trim();
  if (!friendId || !friendId.startsWith('u_') || friendId === myId) {
    return res.status(400).json({ ok: false, error: 'friendId inválido' });
  }

  const box = loadSocialMailbox();
  // Limpiar solicitudes cruzadas o aceptaciones aún no recogidas entre ambos
  box.friendRequests = box.friendRequests.filter(
    r => !((r.fromId === myId && r.toId === friendId) || (r.fromId === friendId && r.toId === myId))
  );
  box.friendResolutions = box.friendResolutions.filter(
    r => !(r.forId === friendId && r.fromId === myId && r.action === 'accept')
  );
  box.messages = box.messages.filter(
    m => !((m.fromId === myId && m.toId === friendId) || (m.fromId === friendId && m.toId === myId))
  );

  const alreadyQueued = box.friendResolutions.some(
    r => r.forId === friendId && r.fromId === myId && r.action === 'remove'
  );
  if (!alreadyQueued) {
    box.friendResolutions.push({
      id: `fres_${crypto.randomBytes(8).toString('hex')}`,
      forId: friendId,
      fromId: myId,
      action: 'remove',
      friendData: { friendId: myId },
      createdAt: new Date().toISOString()
    });
  }

  saveSocialMailbox(box);
  res.json({ ok: true });
});

app.post('/api/social/messages/send', requireVerifiedGoogleUser, (req, res) => {
  const fromId = req.publicId;
  const toId = String(req.body?.toId || '').trim();
  const text = String(req.body?.text || '').trim().slice(0, 1500);
  if (!toId || !toId.startsWith('u_') || toId === fromId) {
    return res.status(400).json({ ok: false, error: 'Destinatario inválido' });
  }
  if (!text) {
    return res.status(400).json({ ok: false, error: 'El mensaje no puede estar vacío' });
  }

  const rawCard = req.body?.eventCard && typeof req.body.eventCard === 'object' ? req.body.eventCard : null;
  const eventCard = rawCard && String(rawCard.title || '').trim()
    ? {
        title: String(rawCard.title || '').trim().slice(0, 180),
        date: String(rawCard.date || '').trim().slice(0, 30),
        time: String(rawCard.time || '').trim().slice(0, 20),
        venue: String(rawCard.venue || '').trim().slice(0, 140),
        price: String(rawCard.price || '').trim().slice(0, 60),
        city: String(rawCard.city || '').trim().slice(0, 60),
        subType: String(rawCard.subType || '').trim().slice(0, 40),
        url: String(rawCard.url || '').trim().slice(0, 500),
        notes: String(rawCard.notes || '').trim().slice(0, 400),
        eventKey: String(rawCard.eventKey || '').trim().slice(0, 180)
      }
    : null;

  const rawFilter = req.body?.filterCard && typeof req.body.filterCard === 'object' ? req.body.filterCard : null;
  const cleanTagArr = arr => (Array.isArray(arr) ? arr.map(x => String(x || '').trim().slice(0, 60)).filter(Boolean).slice(0, 60) : []);
  const filterCard = rawFilter && String(rawFilter.city || '').trim()
    ? {
        city: String(rawFilter.city || '').trim().slice(0, 60),
        showTypes: cleanTagArr(rawFilter.showTypes),
        venueTags: cleanTagArr(rawFilter.venueTags),
        styleTags: cleanTagArr(rawFilter.styleTags),
        festivalTags: cleanTagArr(rawFilter.festivalTags),
        theaterVenueTags: cleanTagArr(rawFilter.theaterVenueTags),
        exhibitionVenueTags: cleanTagArr(rawFilter.exhibitionVenueTags)
      }
    : null;

  const resaleListingId = String(req.body?.resaleListingId || '').trim().slice(0, 60);
  const resaleEventTitle = String(req.body?.resaleEventTitle || '').trim().slice(0, 180);
  if (resaleListingId) {
    const resaleStore = loadTicketResales();
    const listing = (resaleStore.listings || []).find(l => l.id === resaleListingId);
    if (!listing || listing.status !== 'active') {
      return res.status(403).json({
        ok: false,
        resaleClosed: true,
        error: 'Esta negociación de reventa ya se ha cerrado. Solo podéis seguir hablando si os hacéis amigos.'
      });
    }
  }

  const box = loadSocialMailbox();
  const message = {
    id: `msg_${crypto.randomBytes(8).toString('hex')}`,
    fromId,
    toId,
    fromAlias: String(req.body?.fromAlias || 'Usuario').trim().slice(0, 60),
    text,
    ...(eventCard ? { eventCard } : {}),
    ...(filterCard ? { filterCard } : {}),
    ...(resaleListingId ? { resaleListingId, resaleEventTitle } : {}),
    createdAt: new Date().toISOString()
  };

  box.messages.push(message);
  saveSocialMailbox(box);
  res.json({ ok: true, message });
});

app.post('/api/social/messages/ack', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const ids = Array.isArray(req.body?.messageIds) ? req.body.messageIds : [];
  if (ids.length === 0) return res.json({ ok: true });
  const idSet = new Set(ids.map(String));
  const box = loadSocialMailbox();
  box.messages = box.messages.filter(m => !(m.toId === myId && idSet.has(m.id)));
  saveSocialMailbox(box);
  res.json({ ok: true });
});

function loadSocialLocations() {
  try {
    if (!fs.existsSync(SOCIAL_LOCATIONS_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(SOCIAL_LOCATIONS_PATH, 'utf8'));
    const raw = Array.isArray(parsed?.locations) ? parsed.locations : [];
    const now = Date.now();
    const active = raw.filter(item => item && item.publicId && Number(item.expiresAt) > now);
    if (active.length !== raw.length) {
      saveSocialLocations(active);
    }
    return active;
  } catch {
    return [];
  }
}

function saveSocialLocations(locations) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(SOCIAL_LOCATIONS_PATH, JSON.stringify({ locations }, null, 2), 'utf8');
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildNearbySnapshot(mine, allActive) {
  return allActive
    .filter(item => item.publicId !== mine.publicId)
    .map(item => {
      const distKm = haversineKm(mine.lat, mine.lng, item.lat, item.lng);
      return {
        publicId: item.publicId,
        icon: item.icon || '😎',
        iconImage: item.iconImage || '',
        alias: item.alias || '',
        phrase: item.phrase || '',
        distanceKm: Math.round(distKm * 100) / 100,
        expiresAt: item.expiresAt
      };
    })
    .filter(item => item.distanceKm <= 1.0)
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

app.post('/api/social/location/share', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  const icon = String(req.body?.icon || '').trim().slice(0, 12);
  const iconImage = String(req.body?.iconImage || '').trim().slice(0, 500);
  const alias = String(req.body?.alias || '').trim().slice(0, 60);
  const phrase = String(req.body?.phrase || '').trim().slice(0, 100);
  const durationHours = Number(req.body?.durationHours) === 2 ? 2 : 1;

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ ok: false, error: 'Coordenadas de ubicación inválidas' });
  }
  if (!icon && !iconImage) {
    return res.status(400).json({ ok: false, error: 'El icono es obligatorio para compartir ubicación' });
  }

  const now = Date.now();
  const mine = {
    publicId: myId,
    icon: icon || '😎',
    iconImage,
    alias,
    phrase,
    lat,
    lng,
    durationHours,
    createdAt: now,
    expiresAt: now + durationHours * 60 * 60 * 1000
  };

  const list = loadSocialLocations().filter(item => item.publicId !== myId);
  list.push(mine);
  saveSocialLocations(list);

  res.json({
    ok: true,
    active: true,
    myLocation: {
      publicId: mine.publicId,
      icon: mine.icon,
      iconImage: mine.iconImage,
      alias: mine.alias,
      phrase: mine.phrase,
      durationHours: mine.durationHours,
      expiresAt: mine.expiresAt
    },
    nearby: buildNearbySnapshot(mine, list)
  });
});


app.delete('/api/social/location/share', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const list = loadSocialLocations().filter(item => item.publicId !== myId);
  saveSocialLocations(list);
  res.json({ ok: true, active: false, myLocation: null, nearby: [] });
});

app.get('/api/social/location/nearby', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const list = loadSocialLocations();
  const mine = list.find(item => item.publicId === myId);
  if (!mine) {
    return res.json({ ok: true, active: false, myLocation: null, nearby: [] });
  }
  res.json({
    ok: true,
    active: true,
    myLocation: {
      publicId: mine.publicId,
      icon: mine.icon,
      iconImage: mine.iconImage,
      alias: mine.alias,
      phrase: mine.phrase,
      durationHours: mine.durationHours,
      expiresAt: mine.expiresAt
    },
    nearby: buildNearbySnapshot(mine, list)
  });
});

// =========================================================================
// REVENTA ÉTICA DE ENTRADAS ENTRE PARTICULARES (<= PRECIO ORIGINAL, MAX 2)
// =========================================================================
function loadTicketResales() {
  try {
    if (!fs.existsSync(TICKET_RESALES_PATH)) {
      return { listings: [], reports: [], blockedSellers: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(TICKET_RESALES_PATH, 'utf8'));
    const todayYMD = getMadridCutoffYMD(0);
    const rawListings = Array.isArray(parsed?.listings) ? parsed.listings : [];
    const listings = rawListings.filter(l => l && l.id && (!l.eventDate || l.eventDate >= todayYMD));
    const activeListingIds = new Set(listings.map(l => l.id));
    const rawReports = Array.isArray(parsed?.reports) ? parsed.reports : [];
    const reports = rawReports.filter(r => r && r.listingId && activeListingIds.has(r.listingId));
    const blockedSellers = Array.isArray(parsed?.blockedSellers) ? parsed.blockedSellers : [];
    if (listings.length !== rawListings.length || reports.length !== rawReports.length) {
      saveTicketResales({ listings, reports, blockedSellers });
    }
    return { listings, reports, blockedSellers };
  } catch {
    return { listings: [], reports: [], blockedSellers: [] };
  }
}

function saveTicketResales(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(TICKET_RESALES_PATH, JSON.stringify(data, null, 2), 'utf8');
  scheduleGitHubSync('ticket_resales.json', 300);
}

app.get('/api/resales', (req, res) => {
  const cityFilter = String(req.query.city || '').trim().toLowerCase();
  const eventKeyFilter = String(req.query.eventKey || '').trim();
  const store = loadTicketResales();
  const blocked = new Set(store.blockedSellers || []);
  const list = store.listings.filter(l => {
    if (l.status !== 'active' || blocked.has(l.sellerPublicId)) return false;
    if (cityFilter && String(l.city || '').trim().toLowerCase() !== cityFilter) return false;
    if (eventKeyFilter && l.eventKey !== eventKeyFilter) return false;
    return true;
  });
  res.json({ ok: true, listings: list });
});

app.post('/api/resales', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const store = loadTicketResales();
  if ((store.blockedSellers || []).includes(myId)) {
    return res.status(403).json({ ok: false, error: 'Tu cuenta ha sido bloqueada para publicar entradas de reventa.' });
  }

  const eventKey = String(req.body?.eventKey || '').trim().slice(0, 220);
  const eventTitle = String(req.body?.eventTitle || '').trim().slice(0, 180);
  const eventDate = String(req.body?.eventDate || '').trim().slice(0, 20);
  const eventTime = String(req.body?.eventTime || '').trim().slice(0, 20);
  const eventVenue = String(req.body?.eventVenue || '').trim().slice(0, 140);
  const city = String(req.body?.city || '').trim().slice(0, 60);
  const quantity = Number(req.body?.quantity);
  const originalPriceEur = Number(req.body?.originalPriceEur);
  const resalePriceEur = Number(req.body?.resalePriceEur);
  const hasReceiptConfirmed = req.body?.hasReceiptConfirmed === true;
  const notes = String(req.body?.notes || '').trim().slice(0, 220);

  if (!eventKey || !eventTitle || !eventDate) {
    return res.status(400).json({ ok: false, error: 'Faltan datos del evento.' });
  }
  if (!hasReceiptConfirmed) {
    return res.status(400).json({ ok: false, error: 'Debes confirmar que dispones del comprobante de compra.' });
  }
  if (![1, 2].includes(quantity)) {
    return res.status(400).json({ ok: false, error: 'Solo puedes vender 1 o 2 entradas como máximo.' });
  }
  if (!Number.isFinite(originalPriceEur) || originalPriceEur <= 0) {
    return res.status(400).json({ ok: false, error: 'El precio original debe ser mayor que 0 €.' });
  }
  if (!Number.isFinite(resalePriceEur) || resalePriceEur < 0 || resalePriceEur > originalPriceEur) {
    return res.status(400).json({ ok: false, error: 'El precio de reventa debe ser menor o igual que el precio original.' });
  }

  const activeForSameEvent = store.listings
    .filter(l => l.status === 'active' && l.sellerPublicId === myId && l.eventKey === eventKey)
    .reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
  if (activeForSameEvent + quantity > 2) {
    return res.status(400).json({ ok: false, error: 'Solo puedes publicar un máximo de 2 entradas en total para este evento.' });
  }

  const listing = {
    id: `res_${crypto.randomBytes(8).toString('hex')}`,
    eventKey,
    eventTitle,
    eventDate,
    eventTime,
    eventVenue,
    city,
    sellerPublicId: myId,
    sellerAlias: String(req.body?.sellerAlias || 'Usuario').trim().slice(0, 60),
    sellerAvatar: String(req.body?.sellerAvatar || '😎').trim().slice(0, 12),
    sellerAvatarImage: String(req.body?.sellerAvatarImage || '').trim().slice(0, 500),
    quantity,
    originalPriceEur: Math.round(originalPriceEur * 100) / 100,
    resalePriceEur: Math.round(resalePriceEur * 100) / 100,
    hasReceiptConfirmed: true,
    notes,
    status: 'active',
    // Campos preparados para cobro futuro de 1 € por anuncio
    feeEur: 1,
    paymentStatus: 'free_beta',
    paymentProvider: '',
    paymentRef: '',
    createdAt: new Date().toISOString()
  };

  store.listings.unshift(listing);
  saveTicketResales(store);
  res.json({ ok: true, listing });
});

app.patch('/api/resales/:id', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const id = String(req.params.id || '').trim();
  const nextStatus = String(req.body?.status || '').trim();
  if (!['sold', 'removed'].includes(nextStatus)) {
    return res.status(400).json({ ok: false, error: 'Estado inválido (sold/removed)' });
  }
  const store = loadTicketResales();
  const item = store.listings.find(l => l.id === id);
  if (!item) return res.status(404).json({ ok: false, error: 'Anuncio no encontrado' });
  if (item.sellerPublicId !== myId) {
    return res.status(403).json({ ok: false, error: 'Solo el vendedor puede modificar este anuncio' });
  }
  item.status = nextStatus;
  item.updatedAt = new Date().toISOString();
  saveTicketResales(store);
  res.json({ ok: true, listing: item });
});

app.post('/api/resales/:id/report', requireVerifiedGoogleUser, (req, res) => {
  const myId = req.publicId;
  const id = String(req.params.id || '').trim();
  const reason = String(req.body?.reason || '').trim().slice(0, 200);
  if (!reason) {
    return res.status(400).json({ ok: false, error: 'Indica el motivo de la denuncia.' });
  }
  const store = loadTicketResales();
  const item = store.listings.find(l => l.id === id && l.status === 'active');
  if (!item) return res.status(404).json({ ok: false, error: 'Anuncio no encontrado' });

  const alreadyReported = store.reports.some(r => r.listingId === id && r.reporterPublicId === myId);
  if (alreadyReported) {
    return res.json({ ok: true, alreadyReported: true });
  }
  store.reports.unshift({
    id: `rep_${crypto.randomBytes(8).toString('hex')}`,
    listingId: id,
    reporterPublicId: myId,
    reason,
    createdAt: new Date().toISOString()
  });
  saveTicketResales(store);
  res.json({ ok: true });
});

function getMadridCutoffYMD(daysAgo = 30) {
  const cutoffDate = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Madrid',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(cutoffDate); // "YYYY-MM-DD"
}

function pruneExpiredCommunityEvents(store, retentionDays = 30) {
  if (!store || typeof store.cities !== 'object') return false;
  const cutoffYMD = getMadridCutoffYMD(retentionDays);
  let changed = false;
  for (const [cityName, list] of Object.entries(store.cities)) {
    if (!Array.isArray(list)) continue;
    const kept = list.filter(ev => !ev?.date || ev.date >= cutoffYMD);
    if (kept.length !== list.length) {
      store.cities[cityName] = kept;
      changed = true;
    }
  }
  return changed;
}

function loadCommunityEvents() {
  try {
    if (!fs.existsSync(COMMUNITY_EVENTS_PATH)) {
      return { cities: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(COMMUNITY_EVENTS_PATH, 'utf8'));
    if (!parsed || typeof parsed.cities !== 'object') return { cities: {} };
    if (pruneExpiredCommunityEvents(parsed, 30)) {
      saveCommunityEvents(parsed);
    }
    return parsed;
  } catch {
    return { cities: {} };
  }
}

function saveCommunityEvents(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(COMMUNITY_EVENTS_PATH, JSON.stringify(data, null, 2), 'utf8');
  scheduleGitHubSync('community_events.json', 300);
}

// GET paid community events by city
app.get('/api/community-events', (req, res) => {
  const startMs = Date.now();
  const city = String(req.query.city || '').trim();
  if (!city) {
    return res.json({
      ok: true,
      city: '',
      events: [],
      meta: {
        fileName: path.basename(COMMUNITY_EVENTS_PATH),
        filePath: COMMUNITY_EVENTS_PATH,
        fileExists: fs.existsSync(COMMUNITY_EVENTS_PATH),
        city: '',
        totalInCity: 0,
        activeCount: 0,
        loadTimeMs: Date.now() - startMs,
        loadedAt: new Date().toISOString(),
        allCityRecords: []
      }
    });
  }
  const store = loadCommunityEvents();
  const list = Array.isArray(store.cities[city]) ? store.cities[city] : [];
  const nowParts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Madrid',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date()); // "YYYY-MM-DD HH:MM"
  const sorted = [...list]
    .filter(ev => Boolean(ev?.date))
    .map(ev => {
      const evKey = `${ev.date} ${(ev.time || '23:59').padStart(5, '0')}`;
      return { ...ev, isPast: evKey < nowParts };
    })
    .sort((a, b) => {
      const ka = `${a.date || '9999-99-99'} ${(a.time || '23:59').padStart(5, '0')}`;
      const kb = `${b.date || '9999-99-99'} ${(b.time || '23:59').padStart(5, '0')}`;
      if (ka !== kb) return ka.localeCompare(kb);
      return (a.title || '').localeCompare(b.title || '', 'es');
    });
  const activeCount = sorted.filter(ev => !ev.isPast).length;
  res.json({
    ok: true,
    city,
    events: sorted,
    meta: {
      fileName: path.basename(COMMUNITY_EVENTS_PATH),
      filePath: COMMUNITY_EVENTS_PATH,
      fileExists: fs.existsSync(COMMUNITY_EVENTS_PATH),
      city,
      totalInCity: list.length,
      activeCount,
      loadTimeMs: Date.now() - startMs,
      loadedAt: new Date().toISOString(),
      allCityRecords: list
    }
  });
});

// POST create a paid community event in a city
app.post('/api/community-events', (req, res) => {
  const { city, title, date, time, venue, price, category, description, url, creatorEmail, creatorAlias, creatorAvatar, paid } = req.body || {};
  const cityName = String(city || '').trim();
  const eventCategory = String(category || 'Eventos').trim();
  const eventTitle = String(title || '').trim();
  const eventDate = String(date || '').trim();
  if (!paid) {
    return res.status(402).json({ ok: false, error: 'El evento debe estar pagado para publicarse.' });
  }
  if (!cityName || !eventTitle || !eventDate) {
    return res.status(400).json({ ok: false, error: 'Ciudad, evento y fecha son obligatorios.' });
  }
  if (eventDate < getMadridTodayYMD()) {
    return res.status(400).json({ ok: false, error: 'No se pueden guardar eventos con fecha pasada.' });
  }

  const store = loadCommunityEvents();
  if (!Array.isArray(store.cities[cityName])) {
    store.cities[cityName] = [];
  }
  const newEv = {
    id: 'ce_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
    city: cityName,
    title: eventTitle,
    date: eventDate,
    time: String(time || '20:00').trim(),
    venue: String(venue || cityName).trim(),
    venueTag: eventCategory.toUpperCase().slice(0, 18),
    venueColor: '#ec4899',
    price: String(price || 'Consultar').trim(),
    subType: 'EVENTO',
    description: String(description || '').trim(),
    url: String(url || '').trim(),
    actionLabel: 'Ir a Más info',
    creatorEmail: String(creatorEmail || '').trim().toLowerCase(),
    creatorAlias: String(creatorAlias || '').trim(),
    creatorAvatar: String(creatorAvatar || '🍸').trim(),
    paid: true,
    createdAt: new Date().toISOString()
  };
  store.cities[cityName].push(newEv);
  saveCommunityEvents(store);
  recordAccessLog({
    type: 'community_event',
    email: newEv.creatorEmail,
    city: cityName,
    detail: `Evento creado: ${newEv.title} (${newEv.venueTag})`,
    req
  });
  res.json({ ok: true, event: newEv });
});

// =========================================================================
// BÚSQUEDA EN TIEMPO REAL DE PLAYLISTS / CANCIONES DE GRUPOS (DEEZER + ITUNES)
// =========================================================================
const musicSearchCache = new Map();
const MUSIC_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

app.get('/api/music/artist', async (req, res) => {
  const query = String(req.query.q || '').trim().slice(0, 120);
  if (!query) {
    return res.status(400).json({ ok: false, error: 'Indica el nombre del grupo o artista.' });
  }

  const cacheKey = query.toLowerCase();
  const cached = musicSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({ ok: true, cached: true, ...cached.data });
  }

  const spotifySearchUrl = `https://open.spotify.com/search/${encodeURIComponent(query)}`;
  const youtubeSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query + ' playlist')}`;
  const amazonMusicSearchUrl = `https://music.amazon.com/search/${encodeURIComponent(query)}`;
  const appleMusicSearchUrl = `https://music.apple.com/search?term=${encodeURIComponent(query)}`;

  let artistName = query;
  let artistImage = '';
  let artistUrl = '';
  let source = 'search';
  let tracks = [];

  try {
    const aRes = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(query)}&limit=3`);
    if (aRes.ok) {
      const aJson = await aRes.json();
      const artist = Array.isArray(aJson?.data) && aJson.data[0] ? aJson.data[0] : null;
      if (artist?.id) {
        artistName = artist.name || query;
        artistImage = artist.picture_medium || artist.picture || '';
        artistUrl = artist.link || '';
        const tRes = await fetch(`https://api.deezer.com/artist/${artist.id}/top?limit=10`);
        if (tRes.ok) {
          const tJson = await tRes.json();
          tracks = (Array.isArray(tJson?.data) ? tJson.data : [])
            .filter(t => t && t.title)
            .map(t => ({
              id: String(t.id),
              title: t.title,
              album: t.album?.title || '',
              cover: t.album?.cover_small || artistImage,
              previewUrl: t.preview || '',
              durationSec: Number(t.duration) || 0,
              link: t.link || artistUrl
            }));
          if (tracks.length > 0) source = 'deezer';
        }
      }
    }

    if (tracks.length === 0) {
      const trRes = await fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=10`);
      if (trRes.ok) {
        const trJson = await trRes.json();
        const rawTracks = Array.isArray(trJson?.data) ? trJson.data : [];
        if (rawTracks.length > 0) {
          artistName = rawTracks[0].artist?.name || query;
          artistImage = artistImage || rawTracks[0].artist?.picture_medium || rawTracks[0].album?.cover_medium || '';
          artistUrl = artistUrl || rawTracks[0].artist?.link || rawTracks[0].link || '';
          tracks = rawTracks.map(t => ({
            id: String(t.id),
            title: t.title,
            album: t.album?.title || '',
            cover: t.album?.cover_small || artistImage,
            previewUrl: t.preview || '',
            durationSec: Number(t.duration) || 0,
            link: t.link || artistUrl
          }));
          source = 'deezer';
        }
      }
    }
  } catch {}

  if (tracks.length === 0) {
    try {
      const itRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=10`);
      if (itRes.ok) {
        const itJson = await itRes.json();
        const rawIt = Array.isArray(itJson?.results) ? itJson.results : [];
        if (rawIt.length > 0) {
          artistName = rawIt[0].artistName || query;
          artistImage = artistImage || rawIt[0].artworkUrl100 || '';
          artistUrl = artistUrl || rawIt[0].artistViewUrl || rawIt[0].trackViewUrl || '';
          tracks = rawIt.map(t => ({
            id: String(t.trackId || Math.random()),
            title: t.trackName || '',
            album: t.collectionName || '',
            cover: t.artworkUrl60 || artistImage,
            previewUrl: t.previewUrl || '',
            durationSec: Math.round((Number(t.trackTimeMillis) || 0) / 1000),
            link: t.trackViewUrl || artistUrl
          })).filter(t => t.title);
          if (tracks.length > 0) source = 'itunes';
        }
      }
    } catch {}
  }

  const payload = {
    query,
    artistName,
    artistImage,
    artistUrl: artistUrl || youtubeSearchUrl,
    spotifySearchUrl,
    youtubeSearchUrl,
    amazonMusicSearchUrl,
    appleMusicSearchUrl,
    source,
    tracks
  };

  if (musicSearchCache.size > 300) {
    musicSearchCache.clear();
  }
  musicSearchCache.set(cacheKey, { data: payload, expiresAt: Date.now() + MUSIC_CACHE_TTL_MS });
  res.json({ ok: true, cached: false, ...payload });
});

// GET read-only cached events for a city (usuarios normales, sin scraping)
app.get('/api/city-events', (req, res) => {
  const appConfig = loadAppConfig();
  const cityName = String(req.query.city || appConfig.activeCity || 'Zaragoza').trim();
  const rawEntry = loadCityCacheEntry(cityName);
  const entry = mergeEntryWithAportaciones(cityName, rawEntry);
  res.json({
    ok: true,
    city: cityName,
    cached: Boolean(rawEntry),
    events: entry?.events || [],
    concertVenues: entry?.concertVenues || [],
    concertFestivals: entry?.concertFestivals || [],
    theaterVenues: entry?.theaterVenues || [],
    exhibitionVenues: entry?.exhibitionVenues || [],
    concertStyles: entry?.concertStyles || [],
    meta: entry?.meta || {
      city: cityName,
      logs: [`ℹ️ ${cityName} aún no tiene eventos generados por el administrador.`]
    }
  });
});

// GET listar aportaciones futuras ordenadas por día y hora (público)
app.get('/api/aportaciones', (req, res) => {
  const cityFilter = String(req.query.city || '').trim();
  const todayYMD = formatDateYMD(new Date());
  const rawItems = cityFilter
    ? (loadCityAportaciones(cityFilter).events || [])
    : loadAllAportaciones();
  const upcoming = rawItems
    .filter(ev => ev?.date && ev.date >= todayYMD)
    .sort((a, b) => {
      const ka = `${a.date || '9999-99-99'} ${(a.time || '23:59').padStart(5, '0')}`;
      const kb = `${b.date || '9999-99-99'} ${(b.time || '23:59').padStart(5, '0')}`;
      if (ka !== kb) return ka.localeCompare(kb);
      return String(a.title || '').localeCompare(String(b.title || ''), 'es');
    });
  res.json({ ok: true, items: upcoming, total: upcoming.length });
});

// POST crear aportación de usuario (pasa directamente al calendario, sin URLs)
app.post('/api/aportaciones', (req, res) => {
  const {
    title,
    subType,
    musicStyle,
    venue,
    date,
    time,
    city,
    price,
    imageDataUrl,
    submittedBy,
    submittedByEmail
  } = req.body || {};

  const cleanTitle = String(title || '').trim();
  const cleanSubType = String(subType || '').trim();
  const cleanStyle = String(musicStyle || '').trim();
  const cleanVenue = String(venue || '').trim();
  const cleanDate = String(date || '').trim();
  const cleanTime = String(time || '').trim();
  const cleanCity = String(city || '').trim();
  const cleanPrice = String(price || '').trim();
  const cleanUser = String(submittedBy || '').trim() || (String(submittedByEmail || '').split('@')[0] || 'Usuario');

  if (!cleanTitle || !cleanSubType || !cleanVenue || !cleanDate || !cleanTime || !cleanCity) {
    return res.status(400).json({ error: 'Todos los campos obligatorios deben estar rellenos.' });
  }
  if (!VALID_SHOW_TYPES.includes(cleanSubType)) {
    return res.status(400).json({ error: 'Categoría de espectáculo no válida.' });
  }
  if (cleanSubType === 'Conciertos' && !cleanStyle) {
    return res.status(400).json({ error: 'El estilo musical es obligatorio para Conciertos.' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return res.status(400).json({ error: 'Formato de fecha no válido (YYYY-MM-DD).' });
  }
  if (!/^\d{2}:\d{2}$/.test(cleanTime)) {
    return res.status(400).json({ error: 'Formato de hora no válido (HH:MM).' });
  }

  const todayYMD = formatDateYMD(new Date());
  if (cleanDate < todayYMD) {
    return res.status(400).json({ error: 'La fecha del evento no puede ser anterior a hoy.' });
  }

  // Comprobar duplicado en el calendario de la ciudad y en las aportaciones de esa ciudad
  const normTitle = normalizeTextSimple(cleanTitle).slice(0, 40);
  const cityCacheEntry = loadCityCacheEntry(cleanCity);
  const existingEvents = Array.isArray(cityCacheEntry?.events) ? cityCacheEntry.events : [];
  const aportStore = loadCityAportaciones(cleanCity);
  const existingAport = Array.isArray(aportStore.events) ? aportStore.events : [];

  const stopWords = new Set(['con', 'los', 'las', 'del', 'una', 'uno', 'por', 'para', 'the', 'and', 'sala', 'teatro', 'concierto', 'directo', 'live', 'zaragoza', 'madrid', 'huesca']);
  const toSigWords = (str) => normalizeTextSimple(str).split(' ').filter(w => w.length >= 3 && !stopWords.has(w));
  const inputWords = new Set(toSigWords(cleanTitle));
  const inputVenueNorm = normalizeTextSimple(cleanVenue);

  const matchedExisting = [...existingEvents, ...existingAport].find(ev => {
    if (!ev || ev.date !== cleanDate) return false;
    const evTitleNorm = normalizeTextSimple(ev.title);
    if (!evTitleNorm) return false;
    if (evTitleNorm.slice(0, 40) === normTitle) return true;
    if (normTitle.length >= 4 && evTitleNorm.length >= 4 && (evTitleNorm.includes(normTitle) || normTitle.includes(evTitleNorm))) {
      return true;
    }

    const evWords = toSigWords(ev.title);
    const commonWords = evWords.filter(w => inputWords.has(w));
    const minWords = Math.min(inputWords.size, evWords.length);
    const evVenueNorm = normalizeTextSimple(ev.venue);
    const sameVenue = inputVenueNorm.length >= 4 && evVenueNorm.length >= 4 &&
      (evVenueNorm.includes(inputVenueNorm) || inputVenueNorm.includes(evVenueNorm));
    const sameTime = Boolean(cleanTime && ev.time && ev.time === cleanTime);

    if (commonWords.length >= 2) return true;
    if (commonWords.length >= 1 && minWords === 1 && (sameVenue || sameTime)) return true;
    if (sameVenue && sameTime && ev.subType === cleanSubType) return true;
    return false;
  });

  if (matchedExisting) {
    const matchWhen = `${matchedExisting.date}${matchedExisting.time ? ' a las ' + matchedExisting.time : ''}`;
    const matchWhere = matchedExisting.venue ? ` en ${matchedExisting.venue}` : '';
    return res.status(409).json({
      error: `Ya existe un evento parecido en el calendario (${matchedExisting.title} · ${matchWhen}${matchWhere}). Revisa los datos porque no se ha añadido.`,
      existingEvent: {
        title: matchedExisting.title,
        date: matchedExisting.date,
        time: matchedExisting.time,
        venue: matchedExisting.venue,
        subType: matchedExisting.subType
      }
    });
  }

  const newId = `aport-${crypto.randomBytes(6).toString('hex')}`;
  let savedImageUrl = '';
  if (imageDataUrl) {
    try {
      savedImageUrl = saveAportacionImageDataUrl(imageDataUrl, newId);
    } catch (imgErr) {
      return res.status(400).json({ error: imgErr.message });
    }
  }

  const newEvent = buildAportacionEventObject({
    id: newId,
    title: cleanTitle,
    subType: cleanSubType,
    musicStyle: cleanStyle,
    venue: cleanVenue,
    date: cleanDate,
    time: cleanTime,
    city: cleanCity,
    price: cleanPrice,
    imageUrl: savedImageUrl,
    submittedBy: cleanUser,
    submittedByEmail
  }, { id: newId });

  aportStore.events.push(newEvent);
  saveCityAportaciones(cleanCity, aportStore);

  res.json({
    ok: true,
    fileName: getCityAportacionesFileName(cleanCity),
    event: newEvent
  });
});

// ADMIN: listar todas las aportaciones
app.get('/api/admin/aportaciones', requireAdmin, (req, res) => {
  const items = loadAllAportaciones();
  res.json({ ok: true, items, total: items.length });
});

// ADMIN: editar una aportación existente
app.put('/api/admin/aportaciones/:id', requireAdmin, (req, res) => {
  const id = String(req.params.id || '').trim();
  const { originalCity, title, subType, musicStyle, venue, date, time, city, price, imageDataUrl, removeImage } = req.body || {};

  const searchCities = [];
  if (originalCity) searchCities.push(String(originalCity).trim());
  if (fs.existsSync(APORTACIONES_DIR)) {
    for (const f of fs.readdirSync(APORTACIONES_DIR)) {
      if (f.endsWith('.json')) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(APORTACIONES_DIR, f), 'utf8'));
          if (parsed?.city && !searchCities.includes(parsed.city)) searchCities.push(parsed.city);
        } catch {}
      }
    }
  }

  let foundCity = '';
  let foundIdx = -1;
  let store = null;
  for (const cName of searchCities) {
    const s = loadCityAportaciones(cName);
    const idx = (s.events || []).findIndex(ev => ev.id === id);
    if (idx !== -1) {
      foundCity = cName;
      foundIdx = idx;
      store = s;
      break;
    }
  }

  if (!store || foundIdx === -1) {
    return res.status(404).json({ error: 'Aportación no encontrada.' });
  }

  const existing = store.events[foundIdx];
  let nextImageUrl = existing.imageUrl || '';
  if (removeImage === true) {
    deleteAportacionImageByPath(existing.imageUrl);
    nextImageUrl = '';
  } else if (imageDataUrl) {
    try {
      const savedUrl = saveAportacionImageDataUrl(imageDataUrl, existing.id);
      if (existing.imageUrl && existing.imageUrl !== savedUrl) {
        deleteAportacionImageByPath(existing.imageUrl);
      }
      nextImageUrl = savedUrl;
    } catch (imgErr) {
      return res.status(400).json({ error: imgErr.message });
    }
  }

  const updated = buildAportacionEventObject({
    title: title ?? existing.title,
    subType: subType ?? existing.subType,
    musicStyle: musicStyle ?? existing.musicStyle,
    venue: venue ?? existing.venue,
    date: date ?? existing.date,
    time: time ?? existing.time,
    city: city ?? foundCity,
    price: price ?? existing.price,
    imageUrl: nextImageUrl,
    submittedBy: existing.submittedBy,
    submittedByEmail: existing.submittedByEmail
  }, existing);

  if (updated.city !== foundCity) {
    store.events.splice(foundIdx, 1);
    saveCityAportaciones(foundCity, store);
    const targetStore = loadCityAportaciones(updated.city);
    targetStore.events.push(updated);
    saveCityAportaciones(updated.city, targetStore);
  } else {
    store.events[foundIdx] = updated;
    saveCityAportaciones(foundCity, store);
  }

  res.json({ ok: true, event: updated });
});

// ADMIN: borrar una aportación
app.delete('/api/admin/aportaciones/:id', requireAdmin, (req, res) => {
  const id = String(req.params.id || '').trim();
  const cityHint = String(req.query.city || '').trim();
  const searchCities = cityHint ? [cityHint] : [];
  if (fs.existsSync(APORTACIONES_DIR)) {
    for (const f of fs.readdirSync(APORTACIONES_DIR)) {
      if (f.endsWith('.json')) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(APORTACIONES_DIR, f), 'utf8'));
          if (parsed?.city && !searchCities.includes(parsed.city)) searchCities.push(parsed.city);
        } catch {}
      }
    }
  }

  for (const cName of searchCities) {
    const store = loadCityAportaciones(cName);
    const before = store.events.length;
    const toDelete = store.events.filter(ev => ev.id === id);
    store.events = store.events.filter(ev => ev.id !== id);
    if (store.events.length !== before) {
      toDelete.forEach(ev => deleteAportacionImageByPath(ev.imageUrl));
      saveCityAportaciones(cName, store);
      return res.json({ ok: true, deletedId: id, city: cName });
    }
  }

  res.status(404).json({ error: 'Aportación no encontrada.' });
});

// POST Trigger AI Web & URL Update (solo Admin)
app.post('/api/calendar/update', requireAdmin, async (req, res) => {
  try {
    const db = loadDb();
    if (req.body.preferences?.A) {
      db.userProfile.preferences = {
        A: {
          showTypes: (req.body.preferences.A.showTypes || VALID_SHOW_TYPES).filter(t => VALID_SHOW_TYPES.includes(t)),
          selectedVenues: Array.isArray(req.body.preferences.A.selectedVenues) ? req.body.preferences.A.selectedVenues : []
        }
      };
    }
    if (req.body.selectedCity) {
      db.userProfile.selectedCity = req.body.selectedCity;
    }
    if (req.body.userEmail) {
      db.userProfile.email = String(req.body.userEmail).trim().toLowerCase();
    }

    const appConfig = loadAppConfig();
    const cityName = db.userProfile.selectedCity || appConfig.activeCity || 'Zaragoza';
    const cityConfig = appConfig.cities[cityName] || {
      name: cityName,
      urls: []
    };

    const todayYMD = formatDateYMD(new Date());
    const festivalUrls = appConfig.festivalUrls || [];
    const urlsKey = JSON.stringify({ city: cityConfig.urls || [], festivals: festivalUrls });
    const forceRefresh = req.body.forceRefresh === true;

    const cachedEntry = loadCityCacheEntry(cityName);
    if (!forceRefresh && cachedEntry && cachedEntry.date === todayYMD && cachedEntry.urlsKey === urlsKey) {
      const mergedCached = mergeEntryWithAportaciones(cityName, cachedEntry);
      const cachedLogs = [
        `⚡ Caché diaria (${todayYMD}) para ${cityName}: datos recuperados sin volver a acceder a internet.`,
        ...(cachedEntry.meta?.logs || [])
      ];
      db.lastUpdateMeta = { ...(cachedEntry.meta || {}), logs: cachedLogs };
      saveDb(db);
      return res.json({
        ok: true,
        cached: true,
        events: mergedCached.events || [],
        concertVenues: mergedCached.concertVenues || [],
        concertFestivals: mergedCached.concertFestivals || [],
        theaterVenues: mergedCached.theaterVenues || [],
        exhibitionVenues: mergedCached.exhibitionVenues || [],
        concertStyles: mergedCached.concertStyles || [],
        cityCache: loadAllCityCaches(),
        meta: db.lastUpdateMeta
      });
    }

    const cityCountry = String(cityConfig.country || 'España').trim() || 'España';
    const effectiveFestivalUrls = cityCountry === 'España'
      ? festivalUrls
      : (appConfig.festivalUrlsByCountry?.[cityCountry] || []);

    const updateResult = await runCalendarUpdate({
      cityConfig,
      festivalUrls: effectiveFestivalUrls,
      preferences: db.userProfile.preferences,
      userEmail: db.userProfile.email,
      referenceDate: new Date()
    });

    const meta = {
      updatedAt: updateResult.updatedAt,
      city: updateResult.city,
      referenceDate: updateResult.referenceDate,
      oneYearHorizon: updateResult.oneYearHorizon,
      totalScanned: updateResult.totalScanned,
      totalMatched: updateResult.totalMatched,
      logs: updateResult.logs
    };

    // Guardar la caché de esta ciudad en su propio fichero data/cities/<ciudad>.json
    const newCityEntry = {
      date: todayYMD,
      urlsKey,
      events: updateResult.events,
      concertVenues: updateResult.concertVenues || [],
      concertFestivals: updateResult.concertFestivals || [],
      theaterVenues: updateResult.theaterVenues || [],
      exhibitionVenues: updateResult.exhibitionVenues || [],
      concertStyles: updateResult.concertStyles || [],
      meta
    };
    saveCityCacheEntry(cityName, newCityEntry);
    const mergedFresh = mergeEntryWithAportaciones(cityName, newCityEntry);

    db.lastUpdateMeta = meta;
    saveDb(db);
    res.json({
      ok: true,
      cached: false,
      events: mergedFresh.events,
      concertVenues: mergedFresh.concertVenues,
      concertFestivals: mergedFresh.concertFestivals,
      theaterVenues: mergedFresh.theaterVenues,
      exhibitionVenues: mergedFresh.exhibitionVenues,
      concertStyles: mergedFresh.concertStyles,
      cityCache: loadAllCityCaches(),
      meta: db.lastUpdateMeta
    });
  } catch (err) {
    console.error('Error in /api/calendar/update:', err);
    serverStats.recentErrors.unshift({ timestamp: new Date().toISOString(), route: '/api/calendar/update', message: err.message });
    serverStats.recentErrors = serverStats.recentErrors.slice(0, 50);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// =========================================================================
// PANEL DE ADMINISTRACIÓN (DOBLE CAPA: GOOGLE OAUTH VERIFICADO + CLAVE)
// =========================================================================
function getAdminAllowedEmails() {
  return String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);
}

function getAdminPassword() {
  return String(process.env.ADMIN_PASSWORD || '');
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '');
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  });
  return out;
}

function signAdminSession(email) {
  const payload = Buffer.from(JSON.stringify({
    email,
    exp: Date.now() + ADMIN_SESSION_TTL_MS
  })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminSession(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expectedSig = crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || !parsed.email || !parsed.exp || Date.now() > parsed.exp) return null;
    const allowed = getAdminAllowedEmails();
    if (allowed.length > 0 && !allowed.includes(String(parsed.email).toLowerCase())) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getAdminSessionFromReq(req) {
  const cookies = parseCookies(req);
  return verifyAdminSession(cookies[ADMIN_COOKIE_NAME]);
}

function requireAdmin(req, res, next) {
  const session = getAdminSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ ok: false, error: 'Acceso no autorizado. Inicia sesión de administrador.' });
  }
  req.adminSession = session;
  next();
}

function setAdminSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAdminSessionCookie(req, res) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${ADMIN_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0'
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function timingSafePasswordMatch(input, expected) {
  const a = crypto.createHash('sha256').update(String(input || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/api/admin/session', (req, res) => {
  const session = getAdminSessionFromReq(req);
  const allowedEmails = getAdminAllowedEmails();
  const hasPassword = Boolean(getAdminPassword());
  res.json({
    ok: true,
    authenticated: Boolean(session),
    email: session ? session.email : null,
    configReady: {
      hasEmails: allowedEmails.length > 0,
      hasPassword
    },
    googleClientId: DEFAULT_GOOGLE_CLIENT_ID
  });
});

app.post('/api/admin/login', async (req, res) => {
  const ip = getClientIp(req);
  const now = Date.now();
  const attempt = adminLoginAttempts.get(ip);
  if (attempt && attempt.lockUntil && now < attempt.lockUntil) {
    const mins = Math.ceil((attempt.lockUntil - now) / 60000);
    return res.status(429).json({ ok: false, error: `Demasiados intentos fallidos. Espera ${mins} min.` });
  }

  const allowedEmails = getAdminAllowedEmails();
  const adminPassword = getAdminPassword();
  if (allowedEmails.length === 0 || !adminPassword) {
    return res.status(503).json({
      ok: false,
      error: 'Configura ADMIN_EMAILS y ADMIN_PASSWORD en las variables de entorno del servidor (Faable).'
    });
  }

  const idToken = String(req.body?.idToken || '').trim();
  const password = String(req.body?.password || '');

  const registerFailure = (reason) => {
    const prev = adminLoginAttempts.get(ip) || { count: 0, lockUntil: 0 };
    const nextCount = prev.count + 1;
    const lockUntil = nextCount >= 5 ? now + 15 * 60 * 1000 : 0;
    adminLoginAttempts.set(ip, { count: nextCount, lockUntil });
    recordAccessLog({ type: 'admin_login_failed', detail: reason, req });
  };

  if (!idToken || !password) {
    registerFailure('Falta token de Google o contraseña');
    return res.status(400).json({ ok: false, error: 'Se requiere verificación con Google y contraseña de administrador.' });
  }

  try {
    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    if (!verifyRes.ok) {
      registerFailure('Token de Google inválido o caducado');
      return res.status(401).json({ ok: false, error: 'Token de Google inválido o caducado. Vuelve a iniciar sesión con Google.' });
    }
    const tokenInfo = await verifyRes.json();
    const verifiedEmail = String(tokenInfo.email || '').trim().toLowerCase();
    const emailVerified = tokenInfo.email_verified === true || tokenInfo.email_verified === 'true';
    const audOk = tokenInfo.aud === DEFAULT_GOOGLE_CLIENT_ID;

    if (!emailVerified || !audOk || !allowedEmails.includes(verifiedEmail)) {
      registerFailure(`Email Google no autorizado: ${verifiedEmail || 'desconocido'}`);
      return res.status(403).json({ ok: false, error: 'Esta cuenta de Google no tiene permisos de administrador.' });
    }

    if (!timingSafePasswordMatch(password, adminPassword)) {
      registerFailure(`Contraseña incorrecta para ${verifiedEmail}`);
      return res.status(401).json({ ok: false, error: 'Contraseña de administrador incorrecta.' });
    }

    adminLoginAttempts.delete(ip);
    const token = signAdminSession(verifiedEmail);
    setAdminSessionCookie(req, res, token);
    recordAccessLog({ type: 'admin_login', email: verifiedEmail, detail: 'Acceso al panel de administración', req });
    res.json({ ok: true, email: verifiedEmail });
  } catch (err) {
    registerFailure(`Error verificando Google: ${err.message}`);
    res.status(500).json({ ok: false, error: 'Error verificando credenciales: ' + err.message });
  }
});

app.post('/api/admin/logout', (req, res) => {
  clearAdminSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const mem = process.memoryUsage();
  const db = loadDb();
  const profiles = loadUserProfiles();
  const ceStartMs = Date.now();
  const community = loadCommunityEvents();
  const ceLoadTimeMs = Date.now() - ceStartMs;
  const attendance = loadSharedAttendance();
  const accessLogs = loadAccessLogs();

  const walkDataDir = (dir, prefix = '') => {
    if (!fs.existsSync(dir)) return [];
    let out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out = out.concat(walkDataDir(full, rel));
      } else if (entry.isFile()) {
        const st = fs.statSync(full);
        out.push({
          name: rel,
          isFile: true,
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString()
        });
      }
    }
    return out;
  };

  const files = walkDataDir(DATA_DIR).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));

  const users = Object.entries(profiles).map(([email, p]) => ({
    email,
    alias: p?.alias || '',
    selectedCity: p?.selectedCity || '',
    savedEventsCount: Array.isArray(p?.profileCalendar) ? p.profileCalendar.length : 0
  }));

  const communityCities = {};
  let totalCommunityEvents = 0;
  Object.entries(community.cities || {}).forEach(([city, list]) => {
    const count = Array.isArray(list) ? list.length : 0;
    communityCities[city] = count;
    totalCommunityEvents += count;
  });

  const attendanceKeys = Object.keys(attendance.events || {});
  const totalAttendanceEntries = attendanceKeys.reduce((acc, k) => acc + (attendance.events[k]?.length || 0), 0);

  res.json({
    ok: true,
    adminEmail: req.adminSession.email,
    server: {
      uptimeSeconds: Math.floor(process.uptime()),
      startedAt: serverStats.startedAt,
      nodeVersion: process.version,
      platform: process.platform,
      memory: {
        rssMB: Math.round(mem.rss / 1024 / 1024),
        heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        heapTotalMB: Math.round(mem.heapTotal / 1024 / 1024)
      },
      totalRequests: serverStats.totalRequests,
      apiRequests: serverStats.apiRequests,
      githubSync: {
        enabled: githubDataStoreState.enabled,
        repo: githubDataStoreState.repo,
        branch: githubDataStoreState.branch,
        initialized: githubDataStoreState.initialized,
        lastSyncAt: githubDataStoreState.lastSyncAt,
        lastError: githubDataStoreState.lastError,
        syncedFiles: Array.from(githubDataStoreState.fileShas.keys())
      }
    },
    stats: {
      totalUsers: users.length,
      totalProfileEvents: users.reduce((acc, u) => acc + u.savedEventsCount, 0),
      totalCommunityEvents,
      communityCities,
      totalAttendanceKeys: attendanceKeys.length,
      totalAttendanceEntries,
      cachedCities: Object.keys(loadAllCityCaches())
    },
    files,
    users,
    appConfig: loadAppConfig(),
    lastUpdateMeta: db.lastUpdateMeta || null,
    cityScrapeMetaByCity: Object.fromEntries(
      Object.entries(loadAllCityCaches()).map(([cName, entry]) => [
        cName,
        {
          updatedAt: entry?.meta?.updatedAt || null,
          logs: Array.isArray(entry?.meta?.logs) ? entry.meta.logs : [],
          concertVenuesCount: Array.isArray(entry?.concertVenues) ? entry.concertVenues.length : 0,
          concertVenues: Array.isArray(entry?.concertVenues) ? entry.concertVenues : [],
          theaterVenuesCount: Array.isArray(entry?.theaterVenues) ? entry.theaterVenues.length : 0,
          exhibitionVenuesCount: Array.isArray(entry?.exhibitionVenues) ? entry.exhibitionVenues.length : 0,
          concertStyles: Array.isArray(entry?.concertStyles) ? entry.concertStyles : []
        }
      ])
    ),
    communityEventsLog: {
      fileName: path.basename(COMMUNITY_EVENTS_PATH),
      fileExists: fs.existsSync(COMMUNITY_EVENTS_PATH),
      loadTimeMs: ceLoadTimeMs,
      cities: community.cities || {}
    },
    sharedAttendance: loadSharedAttendance(),
    accessLogs: accessLogs.slice(0, 100),
    recentErrors: serverStats.recentErrors
  });
});

app.post('/api/admin/shared-attendance/clear', requireAdmin, (req, res) => {
  const empty = { events: {} };
  saveSharedAttendance(empty);
  res.json({ ok: true, sharedAttendance: empty });
});

app.get('/api/admin/resales', requireAdmin, (req, res) => {
  const store = loadTicketResales();
  res.json({ ok: true, ...store });
});

app.post('/api/admin/resales/:id/remove', requireAdmin, (req, res) => {
  const id = String(req.params.id || '').trim();
  const store = loadTicketResales();
  const item = store.listings.find(l => l.id === id);
  if (!item) return res.status(404).json({ ok: false, error: 'Anuncio no encontrado' });
  item.status = 'removed';
  item.removedByAdminAt = new Date().toISOString();
  saveTicketResales(store);
  res.json({ ok: true });
});

app.post('/api/admin/resales/block-seller', requireAdmin, (req, res) => {
  const sellerPublicId = String(req.body?.sellerPublicId || '').trim();
  const block = req.body?.block !== false;
  if (!sellerPublicId) return res.status(400).json({ ok: false, error: 'sellerPublicId obligatorio' });
  const store = loadTicketResales();
  const set = new Set(store.blockedSellers || []);
  if (block) {
    set.add(sellerPublicId);
    store.listings.forEach(l => {
      if (l.sellerPublicId === sellerPublicId && l.status === 'active') {
        l.status = 'removed';
        l.removedByAdminAt = new Date().toISOString();
      }
    });
  } else {
    set.delete(sellerPublicId);
  }
  store.blockedSellers = Array.from(set);
  saveTicketResales(store);
  res.json({ ok: true, blockedSellers: store.blockedSellers });
});

app.get('/api/admin/file', requireAdmin, (req, res) => {
  const rawName = String(req.query.name || '').trim();
  if (!rawName || rawName.includes('..')) {
    return res.status(400).json({ ok: false, error: 'Nombre de fichero inválido.' });
  }
  const baseDir = path.resolve(DATA_DIR);
  const fullPath = path.resolve(baseDir, rawName);
  if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return res.status(404).json({ ok: false, error: 'Fichero no encontrado.' });
  }
  try {
    if (req.query.download === '1') {
      return res.download(fullPath, path.basename(fullPath));
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    res.json({ ok: true, name: rawName, sizeBytes: Buffer.byteLength(content, 'utf8'), content });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/admin/export-month', requireAdmin, (req, res) => {
  const defaultMonth = getMadridTodayYMD().slice(0, 7); // "YYYY-MM"
  const rawMonth = String(req.query.month || defaultMonth).trim();
  const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : defaultMonth;

  const community = loadCommunityEvents();
  const profiles = loadUserProfiles();
  const attendance = loadSharedAttendance();
  const accessLogs = loadAccessLogs();

  const communityEventsByCity = {};
  let totalCommunityEvents = 0;
  for (const [cityName, list] of Object.entries(community.cities || {})) {
    if (!Array.isArray(list)) continue;
    const matched = list.filter(ev => String(ev?.date || '').startsWith(month));
    if (matched.length > 0) {
      communityEventsByCity[cityName] = matched;
      totalCommunityEvents += matched.length;
    }
  }

  const usersMonth = Object.entries(profiles).map(([email, p]) => {
    const monthEvents = Array.isArray(p?.profileCalendar)
      ? p.profileCalendar.filter(ev => String(ev?.date || '').startsWith(month))
      : [];
    return {
      email,
      alias: p?.alias || '',
      selectedCity: p?.selectedCity || '',
      monthEventsCount: monthEvents.length,
      monthEvents
    };
  });

  const attendanceMonth = {};
  for (const [eventKey, entries] of Object.entries(attendance.events || {})) {
    if (!Array.isArray(entries)) continue;
    const matched = entries.filter(e =>
      String(e?.chosenDate || '').startsWith(month) ||
      String(e?.updatedAt || '').startsWith(month) ||
      eventKey.startsWith(month)
    );
    if (matched.length > 0) {
      attendanceMonth[eventKey] = matched;
    }
  }

  const logsMonth = accessLogs.filter(l =>
    String(l?.madridTime || l?.timestamp || '').startsWith(month)
  );

  const exportPayload = {
    app: 'go2enjoy.com',
    month,
    exportedAt: new Date().toISOString(),
    exportedBy: req.adminSession.email,
    summary: {
      totalCommunityEvents,
      totalUsers: usersMonth.length,
      totalAttendanceEvents: Object.keys(attendanceMonth).length,
      totalAccessLogs: logsMonth.length
    },
    communityEvents: communityEventsByCity,
    sharedAttendance: attendanceMonth,
    users: usersMonth,
    accessLogs: logsMonth
  };

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="go2enjoy-export-${month}.json"`);
  res.send(JSON.stringify(exportPayload, null, 2));
});

const ARTIST_PROMOTIONS_FILE = path.join(DATA_DIR, 'artist_promotions.json');

function loadArtistPromotions() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(ARTIST_PROMOTIONS_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(ARTIST_PROMOTIONS_FILE, 'utf8'));
    return Array.isArray(parsed?.promotions) ? parsed.promotions : [];
  } catch {
    return [];
  }
}

function getMadridTodayYMD() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
}

function normalizeArtistPromotionsExpiration(promotions) {
  const todayYMD = getMadridTodayYMD();
  let changed = false;
  const list = Array.isArray(promotions) ? promotions : [];
  for (const p of list) {
    if (p && p.status === 'active' && p.performanceDate && todayYMD > String(p.performanceDate).trim()) {
      p.status = 'ended';
      p.endedAt = new Date().toISOString();
      p.endReason = 'expired_after_event';
      changed = true;
    }
  }
  return { list, changed };
}

function saveArtistPromotions(promotions) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(
    ARTIST_PROMOTIONS_FILE,
    JSON.stringify({ updatedAt: new Date().toISOString(), promotions: Array.isArray(promotions) ? promotions : [] }, null, 2),
    'utf8'
  );
  scheduleGitHubSync('artist_promotions.json');
}

function normalizeCityCompare(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

const driveImageCache = new Map();

app.get('/api/drive-image', async (req, res) => {
  try {
    const id = String(req.query.id || '').trim();
    const szRaw = String(req.query.sz || 'w400').trim();
    if (!/^[a-zA-Z0-9_-]{10,120}$/.test(id)) {
      return res.status(400).send('Invalid id');
    }
    const sz = /^[wh]\d{2,4}$/i.test(szRaw) ? szRaw : 'w400';
    const cacheKey = `${id}:${sz}`;
    const cached = driveImageCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(cached.buffer);
    }

    const candidates = [
      `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=${encodeURIComponent(sz)}`,
      `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=${encodeURIComponent(sz)}`
    ];

    for (const targetUrl of candidates) {
      try {
        const upstream = await fetch(targetUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Go2Enjoy/1.0)' }
        });
        if (!upstream.ok) continue;
        const ctype = String(upstream.headers.get('content-type') || '');
        if (!ctype.startsWith('image/')) continue;
        const arrBuf = await upstream.arrayBuffer();
        const buffer = Buffer.from(arrBuf);
        if (!buffer.length) continue;

        if (driveImageCache.size >= 150) {
          const oldestKey = driveImageCache.keys().next().value;
          if (oldestKey) driveImageCache.delete(oldestKey);
        }
        driveImageCache.set(cacheKey, {
          buffer,
          contentType: ctype,
          expiresAt: Date.now() + 30 * 60 * 1000
        });
        res.setHeader('Content-Type', ctype);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.send(buffer);
      } catch {}
    }

    return res.status(404).send('Image not found');
  } catch {
    return res.status(500).send('Image proxy error');
  }
});

app.get('/api/artist-promotions/active', (req, res) => {
  try {
    const { list, changed } = normalizeArtistPromotionsExpiration(loadArtistPromotions());
    if (changed) saveArtistPromotions(list);
    const cityFilter = normalizeCityCompare(req.query.city || '');
    const active = list
      .filter(p => {
        if (!p || p.status !== 'active' || !p.bannerUrl || !p.targetUrl) return false;
        if (cityFilter) {
          return normalizeCityCompare(p.performanceCity || '') === cityFilter;
        }
        return true;
      })
      .map(p => ({
        id: p.id,
        artistCategory: p.artistCategory || '',
        artistName: p.artistName || '',
        bannerUrl: p.bannerUrl,
        performanceDate: p.performanceDate || '',
        performanceTime: p.performanceTime || '',
        performanceCity: p.performanceCity || '',
        performanceVenue: p.performanceVenue || '',
        targetUrl: p.targetUrl
      }));
    res.json({ ok: true, promotions: active });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error leyendo promociones activas' });
  }
});

app.get('/api/admin/artist-promotions', requireAdmin, (req, res) => {
  try {
    const { list, changed } = normalizeArtistPromotionsExpiration(loadArtistPromotions());
    if (changed) saveArtistPromotions(list);
    res.json({ ok: true, promotions: list });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error leyendo promociones' });
  }
});

app.post('/api/admin/artist-promotions/:id/activate', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const { list } = normalizeArtistPromotionsExpiration(loadArtistPromotions());
    const target = list.find(p => p.id === id);
    if (!target) return res.status(404).json({ ok: false, error: 'Promoción no encontrada' });
    const todayYMD = getMadridTodayYMD();
    if (target.performanceDate && todayYMD > String(target.performanceDate).trim()) {
      return res.status(400).json({ ok: false, error: 'La fecha de esta actuación ya ha pasado.' });
    }
    target.status = 'active';
    target.activatedAt = new Date().toISOString();
    target.activatedBy = req.adminSession?.email || 'admin';
    target.endReason = '';
    saveArtistPromotions(list);
    recordAccessLog({
      type: 'admin_promo_activate',
      email: req.adminSession?.email || '',
      city: target.performanceCity || '',
      detail: `Promoción activada: ${target.artistName} (${target.performanceDate})`,
      req
    });
    res.json({ ok: true, promotion: target });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error activando promoción' });
  }
});

app.post('/api/admin/artist-promotions/:id/end', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const list = loadArtistPromotions();
    const target = list.find(p => p.id === id);
    if (!target) return res.status(404).json({ ok: false, error: 'Promoción no encontrada' });
    target.status = 'ended';
    target.endedAt = new Date().toISOString();
    target.endedBy = req.adminSession?.email || 'admin';
    target.endReason = 'manual';
    saveArtistPromotions(list);
    recordAccessLog({
      type: 'admin_promo_end',
      email: req.adminSession?.email || '',
      city: target.performanceCity || '',
      detail: `Promoción terminada: ${target.artistName} (${target.performanceDate})`,
      req
    });
    res.json({ ok: true, promotion: target });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error terminando promoción' });
  }
});

app.delete('/api/admin/artist-promotions/:id', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const list = loadArtistPromotions();
    const next = list.filter(p => p.id !== id);
    if (next.length === list.length) {
      return res.status(404).json({ ok: false, error: 'Promoción no encontrada' });
    }
    saveArtistPromotions(next);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error eliminando promoción' });
  }
});

app.get('/api/artist-promotions', async (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const verified = await verifyGoogleAccessToken(token);
    if (!verified?.email) {
      return res.status(401).json({ ok: false, error: 'Conecta Google Drive primero.' });
    }
    const email = verified.email.toLowerCase();
    const { list: all, changed } = normalizeArtistPromotionsExpiration(loadArtistPromotions());
    if (changed) saveArtistPromotions(all);
    const mine = all.filter(p => String(p.userEmail || '').toLowerCase() === email);
    res.json({ ok: true, promotions: mine });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error leyendo promociones' });
  }
});

app.post('/api/artist-promotions', async (req, res) => {
  try {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const verified = await verifyGoogleAccessToken(token);
    if (!verified?.email) {
      return res.status(401).json({ ok: false, error: 'Conecta Google Drive primero.' });
    }
    const body = req.body || {};
    const validCats = ['Conciertos', 'Teatro', 'Cine', 'Exposiciones'];
    const artistCategory = String(body.artistCategory || '').trim();
    const artistName = String(body.artistName || '').trim().slice(0, 80);
    const bannerUrl = String(body.bannerUrl || '').trim();
    const bannerSlot = Number.isInteger(Number(body.bannerSlot)) ? Number(body.bannerSlot) : 0;
    const performanceDate = String(body.performanceDate || '').trim().slice(0, 20);
    const performanceTime = String(body.performanceTime || '').trim().slice(0, 10);
    const performanceCity = String(body.performanceCity || '').trim().slice(0, 60);
    const performanceVenue = String(body.performanceVenue || '').trim().slice(0, 80);
    const targetUrl = String(body.targetUrl || '').trim().slice(0, 500);
    const userAlias = String(body.userAlias || '').trim().slice(0, 60);

    if (!validCats.includes(artistCategory) || artistName.length < 2) {
      return res.status(400).json({ ok: false, error: 'Falta categoría o nombre artístico válido.' });
    }
    if (!bannerUrl) {
      return res.status(400).json({ ok: false, error: 'Selecciona un banner válido.' });
    }
    if (!performanceDate) {
      return res.status(400).json({ ok: false, error: 'Selecciona una fecha de actuación.' });
    }
    if (!performanceCity) {
      return res.status(400).json({ ok: false, error: 'Indica la ciudad donde es el evento.' });
    }
    if (!/^https?:\/\/\S+/i.test(targetUrl)) {
      return res.status(400).json({ ok: false, error: 'Introduce una URL de destino válida (http:// o https://).' });
    }

    const email = verified.email.toLowerCase();
    const promotion = {
      id: `promo_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      userEmail: email,
      userAlias: userAlias || artistName,
      artistCategory,
      artistName,
      bannerUrl,
      bannerSlot,
      performanceDate,
      performanceTime,
      performanceCity,
      performanceVenue,
      targetUrl,
      paid: true,
      paidNote: 'Pago aceptado (simulado en pruebas)',
      status: 'pending_review',
      createdAt: new Date().toISOString()
    };

    const all = loadArtistPromotions();
    all.unshift(promotion);
    saveArtistPromotions(all);

    recordAccessLog({
      type: 'artist_promo_create',
      email,
      city: performanceCity,
      detail: `Promoción artista: ${artistName} (${performanceDate})`,
      req
    });

    res.json({ ok: true, promotion });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error guardando promoción' });
  }
});

const localScrapeUploadTokens = new Map();

app.get('/api/admin/download-local-scraper', requireAdmin, (req, res) => {
  try {
    const appConfig = loadAppConfig();
    const requestedCity = String(req.query.city || appConfig.activeCity || 'Madrid').trim();
    const cityConfig = appConfig.cities?.[requestedCity];
    if (!cityConfig) {
      return res.status(404).json({ ok: false, error: `Ciudad no encontrada: ${requestedCity}` });
    }
    const cityCountry = String(cityConfig.country || 'España').trim() || 'España';
    const effectiveFestivalUrls = cityCountry === 'España'
      ? (appConfig.festivalUrls || [])
      : (appConfig.festivalUrlsByCountry?.[cityCountry] || []);

    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').trim();
    const serverOrigin = host ? `${proto}://${host}` : '';

    const uploadToken = crypto.randomBytes(24).toString('hex');
    localScrapeUploadTokens.set(uploadToken, {
      cityName: requestedCity,
      email: req.adminSession?.email || '',
      expiresAt: Date.now() + 2 * 60 * 60 * 1000
    });

    const engineSource = fs.readFileSync(path.join(__dirname, 'scraperEngine.js'), 'utf8');
    const scrapersCitiesDir = path.join(__dirname, 'scrapers', 'cities');
    const scraperCityModules = {};
    if (fs.existsSync(scrapersCitiesDir)) {
      for (const f of fs.readdirSync(scrapersCitiesDir)) {
        if (f.endsWith('.js')) {
          scraperCityModules[f] = fs.readFileSync(path.join(scrapersCitiesDir, f), 'utf8');
        }
      }
    }
    const slug = getCitySlug(requestedCity);
    const fileName = `go2enjoy-scrape-${slug}.js`;

    const scriptContent = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const CITY_NAME = ${JSON.stringify(requestedCity)};
const CITY_CONFIG = ${JSON.stringify(cityConfig)};
const FESTIVAL_URLS = ${JSON.stringify(effectiveFestivalUrls)};
const SERVER_ORIGIN = ${JSON.stringify(serverOrigin)};
const UPLOAD_TOKEN = ${JSON.stringify(uploadToken)};
const ENGINE_SOURCE = ${JSON.stringify(engineSource)};
const SCRAPER_CITY_MODULES = ${JSON.stringify(scraperCityModules)};

async function main() {
  console.log('=== Go2Enjoy Scraper Local: ' + CITY_NAME + ' ===');
  const workDir = path.join(os.tmpdir(), 'go2enjoy_local_runner');
  const citiesDir = path.join(workDir, 'scrapers', 'cities');
  fs.mkdirSync(citiesDir, { recursive: true });

  const cheerioDir = path.join(workDir, 'node_modules', 'cheerio');
  if (!fs.existsSync(cheerioDir)) {
    console.log('Instalando dependencia cheerio (solo la primera vez)...');
    execSync('npm install cheerio --no-save --no-audit --no-fund', { cwd: workDir, stdio: 'inherit' });
  }

  for (const [fname, src] of Object.entries(SCRAPER_CITY_MODULES)) {
    fs.writeFileSync(path.join(citiesDir, fname), src, 'utf8');
  }
  const enginePath = path.join(workDir, '_go2enjoy_engine_tmp.js');
  fs.writeFileSync(enginePath, ENGINE_SOURCE, 'utf8');

  let updateResult;
  try {
    const { runCalendarUpdate } = require(enginePath);
    updateResult = await runCalendarUpdate({
      cityConfig: CITY_CONFIG,
      festivalUrls: FESTIVAL_URLS,
      preferences: { A: { showTypes: ['Conciertos', 'Teatro', 'Cine', 'Exposiciones'], selectedVenues: [] } },
      userEmail: '',
      referenceDate: new Date()
    });
  } finally {
    try { fs.unlinkSync(enginePath); } catch {}
  }

  for (const line of (updateResult.logs || [])) {
    console.log(line);
  }

  const todayYMD = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  const urlsKey = JSON.stringify([...(CITY_CONFIG.urls || []), ...(FESTIVAL_URLS || [])]);
  const meta = {
    updatedAt: updateResult.updatedAt,
    city: updateResult.city,
    referenceDate: updateResult.referenceDate,
    oneYearHorizon: updateResult.oneYearHorizon,
    totalScanned: updateResult.totalScanned,
    totalMatched: updateResult.totalMatched,
    logs: updateResult.logs
  };
  const entry = {
    city: CITY_NAME,
    date: todayYMD,
    urlsKey,
    events: updateResult.events || [],
    concertVenues: updateResult.concertVenues || [],
    concertFestivals: updateResult.concertFestivals || [],
    theaterVenues: updateResult.theaterVenues || [],
    exhibitionVenues: updateResult.exhibitionVenues || [],
    concertStyles: updateResult.concertStyles || [],
    meta
  };

  const outJsonPath = path.join(__dirname, ${JSON.stringify(slug + '.json')});
  fs.writeFileSync(outJsonPath, JSON.stringify(entry, null, 2), 'utf8');
  console.log('\\nGuardado en local:', outJsonPath, '(' + entry.events.length + ' eventos)');

  if (SERVER_ORIGIN && UPLOAD_TOKEN) {
    console.log('Subiendo resultado al servidor (' + SERVER_ORIGIN + ')...');
    try {
      const res = await fetch(SERVER_ORIGIN + '/api/admin/upload-city-cache', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-upload-token': UPLOAD_TOKEN
        },
        body: JSON.stringify(entry)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        console.log('✅ Subido correctamente al servidor y sincronizado con GitHub data-store (' + data.totalEvents + ' eventos).');
      } else {
        console.warn('⚠️ No se pudo subir automaticamente (' + (data.error || ('HTTP ' + res.status)) + '). Sube ' + path.basename(outJsonPath) + ' manualmente a data/cities/ en tu rama data-store.');
      }
    } catch (err) {
      console.warn('⚠️ Error de red al subir (' + err.message + '). Sube ' + path.basename(outJsonPath) + ' manualmente a data/cities/ en tu rama data-store.');
    }
  }
}

main().catch((err) => {
  console.error('❌ Error:', err);
  process.exit(1);
});
`;

    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(scriptContent);
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error generando scraper local' });
  }
});

app.post('/api/admin/upload-city-cache', (req, res) => {
  try {
    const uploadToken = String(req.headers['x-upload-token'] || '').trim();
    let authorized = false;
    let actorEmail = '';
    if (uploadToken) {
      const tok = localScrapeUploadTokens.get(uploadToken);
      if (tok && tok.expiresAt > Date.now()) {
        authorized = true;
        actorEmail = tok.email || '';
      }
    }
    if (!authorized) {
      const adminSess = typeof getAdminSessionFromReq === 'function' ? getAdminSessionFromReq(req) : null;
      if (adminSess) {
        authorized = true;
        actorEmail = adminSess.email || '';
      }
    }
    if (!authorized) {
      return res.status(401).json({ ok: false, error: 'Token de subida inválido o caducado (2h).' });
    }

    const body = req.body || {};
    const cityName = String(body.city || '').trim();
    if (!cityName || !Array.isArray(body.events)) {
      return res.status(400).json({ ok: false, error: 'Payload de ciudad inválido.' });
    }

    const entry = {
      date: String(body.date || new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })),
      urlsKey: String(body.urlsKey || ''),
      events: body.events,
      concertVenues: Array.isArray(body.concertVenues) ? body.concertVenues : [],
      concertFestivals: Array.isArray(body.concertFestivals) ? body.concertFestivals : [],
      theaterVenues: Array.isArray(body.theaterVenues) ? body.theaterVenues : [],
      exhibitionVenues: Array.isArray(body.exhibitionVenues) ? body.exhibitionVenues : [],
      concertStyles: Array.isArray(body.concertStyles) ? body.concertStyles : [],
      meta: body.meta && typeof body.meta === 'object' ? body.meta : { updatedAt: new Date().toISOString(), city: cityName }
    };

    saveCityCacheEntry(cityName, entry);
    const db = loadDb();
    db.lastUpdateMeta = entry.meta;
    saveDb(db);

    if (uploadToken) localScrapeUploadTokens.delete(uploadToken);

    recordAccessLog({
      type: 'local_scrape_upload',
      email: actorEmail,
      city: cityName,
      detail: `Subida desde scraper local (${entry.events.length} eventos)`,
      req
    });

    res.json({ ok: true, city: cityName, totalEvents: entry.events.length });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Error guardando caché subida' });
  }
});

if (require.main === module) {
  (async () => {
    await initGitHubDataStore();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 go2enjoy.com server running on http://0.0.0.0:${PORT}`);
    });
  })();
}

module.exports = app;
