const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const SPANISH_MONTHS = {
  enero: 0, ene: 0, january: 0, jan: 0, janvier: 0, janv: 0, janeiro: 0, gennaio: 0, gen: 0, januar: 0,
  febrero: 1, feb: 1, february: 1, fevrier: 1, février: 1, fevr: 1, fevereiro: 1, fev: 1, febbraio: 1, februar: 1,
  marzo: 2, mar: 2, march: 2, mars: 2, marco: 2, março: 2,
  abril: 3, abr: 3, april: 3, apr: 3, avril: 3, avr: 3, aprile: 3,
  mayo: 4, may: 4, mai: 4, maio: 4, maggio: 4, mag: 4,
  junio: 5, jun: 5, june: 5, juin: 5, junho: 5, giugno: 5, giu: 5, juni: 5,
  julio: 6, jul: 6, july: 6, juillet: 6, juil: 6, julho: 6, luglio: 6, lug: 6, juli: 6,
  agosto: 7, ago: 7, august: 7, aug: 7, aout: 7, août: 7,
  septiembre: 8, sep: 8, set: 8, september: 8, sept: 8, septembre: 8, setembro: 8, settembre: 8,
  octubre: 9, oct: 9, october: 9, octobre: 9, outubro: 9, out: 9, ottobre: 9, ott: 9, oktober: 9, okt: 9,
  noviembre: 10, nov: 10, november: 10, novembre: 10, novembro: 10,
  diciembre: 11, dic: 11, december: 11, dec: 11, decembre: 11, décembre: 11, dezembro: 11, dez: 11, dicembre: 11, dezember: 11
};

const MONTH_NAMES_PATTERN = Object.keys(SPANISH_MONTHS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const DAY_NAMES_TO_INDEX = {
  domingo: 0, dom: 0,
  lunes: 1, lun: 1,
  martes: 2, mar: 2,
  miercoles: 3, miércoles: 3, mie: 3, mié: 3,
  jueves: 4, jue: 4,
  viernes: 5, vie: 5,
  sabado: 6, sábado: 6, sab: 6, sáb: 6
};

const VALID_SHOW_TYPES = ['Conciertos', 'Teatro', 'Cine', 'Exposiciones'];

const VENUE_COLOR_PALETTE = [
  '#6366f1', // Indigo
  '#ec4899', // Pink
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#06b6d4', // Cyan
  '#8b5cf6', // Violet
  '#ef4444', // Red
  '#14b8a6', // Teal
  '#f97316', // Orange
  '#3b82f6', // Blue
  '#84cc16', // Lime
  '#d946ef', // Fuchsia
  '#e11d48', // Rose
  '#0ea5e9'  // Sky
];

// Catálogo de Salas de Concierto y Espacios Escénicos reales
const KNOWN_VENUE_META = [
  { match: ['auditorio', 'princesa leonor', 'mozart', 'galve'], tag: 'AUDITORIO ZGZ', name: 'Auditorio de Zaragoza', color: '#6366f1' },
  { match: ['rock & blues', 'rock and blues', 'rock&blues', 'rock-blues'], tag: 'ROCK & BLUES', name: 'Rock & Blues Café', color: '#f59e0b' },
  { match: ['sala lopez', 'sala lópez', 'salalopez', 'lopez', 'lópez'], tag: 'SALA LÓPEZ', name: 'Sala López', color: '#10b981' },
  { match: ['oasis', 'salaoasis'], tag: 'SALA OASIS', name: 'Sala Oasis', color: '#ec4899' },
  { match: ['creedence'], tag: 'SALA CREEDENCE', name: 'Sala Creedence', color: '#ef4444' },
  { match: ['la ley seca', 'ley seca'], tag: 'LA LEY SECA', name: 'La Ley Seca', color: '#8b5cf6' },
  { match: ['principe felipe', 'príncipe felipe'], tag: 'PRÍNCIPE FELIPE', name: 'Pabellón Príncipe Felipe', color: '#06b6d4' },
  { match: ['lata de bombillas', 'lata bombillas', 'lata gourmet'], tag: 'LATA BOMBILLAS', name: 'La Lata de Bombillas', color: '#84cc16' },
  // Unificamos "La Casa del Loco" y "Loco Zaragoza" bajo el TAG solicitado [LOCO ZARAGOZA] para evitar duplicados
  { match: ['casa del loco', 'loco zaragoza', 'locozaragoza'], tag: 'LOCO ZARAGOZA', name: 'La Casa del Loco (Loco Zaragoza)', color: '#f97316' },
  { match: ['teatro de las esquinas', 'esquinas'], tag: 'TEATRO ESQUINAS', name: 'Teatro de las Esquinas', color: '#d946ef' },
  { match: ['campana de los perdidos', 'campana perdidos', 'campana underground'], tag: 'LA CAMPANA', name: 'La Campana Underground', color: '#14b8a6' },
  { match: ['boveda', 'bóveda'], tag: 'LA BÓVEDA', name: 'La Bóveda del Albergue', color: '#0ea5e9' },
  { match: ['refugio del crapula', 'refugio del crápula'], tag: 'REFUGIO CRÁPULA', name: 'El Refugio del Crápula', color: '#a855f7' },
  { match: ['sala z', 'salaz'], tag: 'SALA Z', name: 'Sala Z', color: '#22c55e' },
  { match: ['sala utopia', 'utopia'], tag: 'SALA UTOPÍA', name: 'Sala Utopía', color: '#eab308' },
  { match: ['moliner 7'], tag: 'MOLINER 7', name: 'Moliner 7', color: '#06b6d4' },
  { match: ['belushi'], tag: 'BELUSHI', name: 'Belushi', color: '#f43f5e' },
  { match: ['sala genius', 'genius'], tag: 'SALA GENIUS', name: 'Sala Genius', color: '#3b82f6' },
  { match: ['sala corleone', 'corleone'], tag: 'SALA CORLEONE', name: 'Sala Corleone', color: '#ef4444' },
  { match: ['espacio joven ibercaja', 'fundacion ibercaja', 'fundación ibercaja', 'patio de la infanta', 'ibercaja'], tag: 'IBERCAJA', name: 'Fundación / Espacio Ibercaja', color: '#3b82f6' },
  { match: ['caixaforum'], tag: 'CAIXAFORUM', name: 'CaixaForum Zaragoza', color: '#0284c7' },
  { match: ['el tunel', 'el túnel'], tag: 'EL TÚNEL', name: 'El Túnel (Centro de Artes)', color: '#7c3aed' },
  { match: ['centro civico', 'centro cívico', 'centros civicos', 'centros cívicos'], tag: 'CENTRO CÍVICO', name: 'Centros Cívicos Zaragoza', color: '#e11d48' },
  { match: ['teatro principal'], tag: 'TEATRO PRINCIPAL', name: 'Teatro Principal', color: '#f43f5e' },
  { match: ['teatro de la estacion', 'teatro de la estación'], tag: 'T. LA ESTACIÓN', name: 'Teatro de la Estación', color: '#fb7185' },
  { match: ['teatro del mercado'], tag: 'T. DEL MERCADO', name: 'Teatro del Mercado', color: '#e11d48' },
  { match: ['teatro arbole', 'teatro arbolé'], tag: 'TEATRO ARBOLÉ', name: 'Teatro Arbolé', color: '#f97316' },
  { match: ['sotano magico', 'sótano mágico'], tag: 'EL SÓTANO MÁGICO', name: 'El Sótano Mágico', color: '#a855f7' },
  { match: ['sala venecia'], tag: 'SALA VENECIA', name: 'Sala Venecia', color: '#ec4899' },
  { match: ['palacio de congresos'], tag: 'PALACIO CONGRESOS', name: 'Palacio de Congresos', color: '#14b8a6' },
  { match: ['iglesia de san pablo', 'san pablo'], tag: 'IGLESIA SAN PABLO', name: 'Iglesia de San Pablo', color: '#0ea5e9' },
  { match: ['filmoteca'], tag: 'FILMOTECA', name: 'Filmoteca de Zaragoza', color: '#eab308' },
  { match: ['pablo serrano', 'iaacc'], tag: 'IAACC P. SERRANO', name: 'IAACC Pablo Serrano', color: '#10b981' },
  { match: ['museo goya'], tag: 'MUSEO GOYA', name: 'Museo Goya', color: '#f59e0b' },
  { match: ['la lonja'], tag: 'LA LONJA', name: 'La Lonja', color: '#06b6d4' },
  { match: ['palacio de sastago', 'palacio de sástago'], tag: 'PALACIO SÁSTAGO', name: 'Palacio de Sástago', color: '#8b5cf6' },
  { match: ['centro de historias'], tag: 'CENTRO HISTORIAS', name: 'Centro de Historias', color: '#ec4899' },
  { match: ['etopia'], tag: 'ETOPIA', name: 'Etopia Centro de Arte', color: '#14b8a6' },
  { match: ['paraninfo'], tag: 'PARANINFO', name: 'Paraninfo Universidad de Zaragoza', color: '#3b82f6' },
  { match: ['pablo gargallo'], tag: 'M. PABLO GARGALLO', name: 'Museo Pablo Gargallo', color: '#84cc16' },
  { match: ['alma mater'], tag: 'ALMA MATER', name: 'Alma Mater Museum', color: '#d946ef' },
  { match: ['torreon fortea', 'torreón fortea'], tag: 'TORREÓN FORTEA', name: 'Torreón Fortea', color: '#f97316' },
  { match: ['morlanes'], tag: 'CASA MORLANES', name: 'Casa de los Morlanes', color: '#22c55e' },
  // Salas y espacios de Madrid
  { match: ['movistar arena', 'wizink'], tag: 'MOVISTAR ARENA', name: 'Movistar Arena', color: '#6366f1' },
  { match: ['la riviera'], tag: 'LA RIVIERA', name: 'La Riviera', color: '#ec4899' },
  { match: ['cafe central', 'café central'], tag: 'CAFÉ CENTRAL', name: 'Café Central', color: '#f59e0b' },
  { match: ['teatro flamenco madrid'], tag: 'T. FLAMENCO MAD', name: 'Teatro Flamenco Madrid', color: '#f97316' },
  { match: ['nuevo teatro alcala', 'nuevo teatro alcalá'], tag: 'TEATRO ALCALÁ', name: 'Nuevo Teatro Alcalá', color: '#e11d48' },
  { match: ['circo price'], tag: 'CIRCO PRICE', name: 'Teatro Circo Price', color: '#d946ef' },
  { match: ['teatro real'], tag: 'TEATRO REAL', name: 'Teatro Real', color: '#8b5cf6' },
  { match: ['teatro espanol', 'teatro español'], tag: 'TEATRO ESPAÑOL', name: 'Teatro Español', color: '#ef4444' },
  { match: ['sala el sol', 'el sol'], tag: 'SALA EL SOL', name: 'Sala El Sol', color: '#eab308' },
  { match: ['clamores'], tag: 'SALA CLAMORES', name: 'Sala Clamores', color: '#06b6d4' },
  { match: ['galileo'], tag: 'GALILEO GALILEI', name: 'Sala Galileo Galilei', color: '#10b981' },
  { match: ['siroco'], tag: 'SIROCO', name: 'Sala Siroco', color: '#84cc16' },
  { match: ['villanos'], tag: 'SALA VILLANOS', name: 'Sala Villanos', color: '#f43f5e' },
  { match: ['museo del prado'], tag: 'MUSEO DEL PRADO', name: 'Museo del Prado', color: '#3b82f6' },
  { match: ['reina sofia', 'reina sofía'], tag: 'REINA SOFÍA', name: 'Museo Reina Sofía', color: '#14b8a6' },
  { match: ['thyssen'], tag: 'THYSSEN', name: 'Museo Thyssen-Bornemisza', color: '#0ea5e9' },
  { match: ['matadero'], tag: 'MATADERO', name: 'Matadero Madrid', color: '#a855f7' }
];

const INVALID_VENUE_PATTERNS = /consultar\s*precio|no\s*publica\s*el\s*precio|cons[uú]ltalo\s*en\s*su\s*web|inscripci[oó]n|gratis|entrada\s*libre|agotado|sold\s*out|desde\s+\d|a\s+partir\s+de|taquilla|anticipada|invitaci[oó]n|por\s+confirmar|\btba\b|comprar\s*entradas|ver\s*web|hora\s*por\s*confirmar|todas\s*las\s*edades|p[uú]blico|precio|€|\beuros?\b|^\d+[,.]?\d*\s*€?|^otros\s+escenarios|^otras\s+salas|^zaragoza$|^madrid$|^barcelona$|^hoy$/i;

function normalizeText(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function isInvalidVenueString(str) {
  const s = (str || '').trim();
  if (!s || s.length < 3 || s.length > 48) return true;
  return INVALID_VENUE_PATTERNS.test(s);
}

function resolveVenueTagAndColor(rawVenue, city = 'Zaragoza', onlyKnownPresets = false) {
  let clean = (rawVenue || '')
    .split('★')[0]
    .split('·')[0]
    .replace(/^Sala de Música\.?\s*/i, 'Sala ')
    .replace(/&#038;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

  const norm = normalizeText(clean);
  const cityNorm = normalizeText(city || 'zaragoza');
  for (const preset of KNOWN_VENUE_META) {
    const presetNameNorm = normalizeText(preset.name || '');
    const isZaragozaPreset = presetNameNorm.includes('zaragoza') || preset.tag === 'TEATRO ESQUINAS' || preset.tag === 'AUDITORIO ZGZ' || preset.tag === 'CENTRO CÍVICO';
    if (isZaragozaPreset && !cityNorm.includes('zaragoza') && !norm.includes('zaragoza')) continue;
    const isMadridPreset = presetNameNorm.includes('madrid') || preset.tag === 'MATADERO';
    if (isMadridPreset && !cityNorm.includes('madrid') && !norm.includes('madrid')) continue;

    if (preset.match.some(m => norm.includes(normalizeText(m)))) {
      return {
        venueName: preset.name,
        venueTag: preset.tag,
        venueColor: preset.color
      };
    }
  }

  if (onlyKnownPresets || isInvalidVenueString(clean)) {
    return {
      venueName: `Otros Escenarios (${city})`,
      venueTag: 'OTROS ESCENARIOS',
      venueColor: '#64748b'
    };
  }

  const shortTag = clean
    .toUpperCase()
    .replace(/^(SALA DE MÚSICA|CENTRO CÍVICO|ESPACIO JOVEN)\s+/i, '')
    .slice(0, 18)
    .trim();

  let hash = 0;
  for (let i = 0; i < norm.length; i++) {
    hash = (hash * 31 + norm.charCodeAt(i)) >>> 0;
  }
  const color = VENUE_COLOR_PALETTE[hash % VENUE_COLOR_PALETTE.length];

  return {
    venueName: clean,
    venueTag: shortTag || 'OTROS ESCENARIOS',
    venueColor: color
  };
}

function normalizeShowType(typeStr) {
  const n = normalizeText(typeStr);
  if (n.startsWith('teatro') || n.includes('teatro') || n.includes('escena')) return 'Teatro';
  if (n.startsWith('concierto') || n.includes('musica') || n.includes('concierto')) return 'Conciertos';
  if (n.startsWith('cine') || n.includes('cartelera') || n.includes('filmoteca') || n.includes('pelicula')) return 'Cine';
  if (n.startsWith('exposicion') || n.includes('exposicion') || n.includes('museo')) return 'Exposiciones';
  return null;
}

function formatDateYMD(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(baseDate, days) {
  const d = new Date(baseDate.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function parseSpanishDateText(text, urlSlug, referenceDate) {
  const ref = new Date(referenceDate.getTime());
  ref.setHours(12, 0, 0, 0);
  const raw = (text || '').trim();
  const combined = `${raw} ${urlSlug || ''}`;

  const isoMatch = combined.match(/\b(202\d)-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const dt = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 12, 0, 0);
    if (!isNaN(dt.getTime())) return dt;
  }

  if (/\b(hoy|today|aujourd'hui|hoje|oggi)\b/i.test(raw)) return new Date(ref.getTime());
  if (/\b(mañana|tomorrow|demain|amanhã|domani)\b/i.test(raw)) return addDays(ref, 1);

  const monthRegex = new RegExp(`(\\d{1,2})\\s*(?:de\\s+|d'|of\\s+)?(${MONTH_NAMES_PATTERN})\\b|\\b(${MONTH_NAMES_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i');
  const mMatch = combined.match(monthRegex);
  if (mMatch) {
    const dayNum = parseInt(mMatch[1] || mMatch[4], 10);
    const monthName = (mMatch[2] || mMatch[3]).toLowerCase();
    const monthIdx = SPANISH_MONTHS[monthName];
    if (monthIdx !== undefined) {
      let year = ref.getFullYear();
      let candidate = new Date(year, monthIdx, dayNum, 12, 0, 0);
      if (candidate.getTime() < ref.getTime() - 2 * 86400000) {
        candidate = new Date(year + 1, monthIdx, dayNum, 12, 0, 0);
      }
      return candidate;
    }
  }

  const shortMatch = raw.match(/\b(lun|mar|mi[eé]|jue|vie|s[aá]b|dom)[a-záéíóú]*\.?\s+(\d{1,2})\b/i);
  if (shortMatch) {
    const dayNum = parseInt(shortMatch[2], 10);
    let year = ref.getFullYear();
    let month = ref.getMonth();
    let candidate = new Date(year, month, dayNum, 12, 0, 0);
    if (candidate.getTime() < ref.getTime() - 86400000) {
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
      candidate = new Date(year, month, dayNum, 12, 0, 0);
    }
    return candidate;
  }

  for (const [dayName, dayIdx] of Object.entries(DAY_NAMES_TO_INDEX)) {
    const rgx = new RegExp(`\\b${dayName}\\b`, 'i');
    if (rgx.test(raw)) {
      const currentDay = ref.getDay();
      const diff = (dayIdx - currentDay + 7) % 7;
      return addDays(ref, diff);
    }
  }

  return new Date(ref.getTime());
}

function extractTimeFromText(text) {
  const m = (text || '').match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '19:30';
}

const STYLE_DETECTION_RULES = [
  { label: 'Rock', tag: 'ROCK', color: '#ef4444', keywords: ['rock', 'rock & roll', 'rock and roll', 'hard rock', 'garage rock', 'rockabilly', 'surf rock', 'rock progresivo', 'prog rock', 'tributo a nirvana', 'grunge', 'hombres g', 'bunbury', 'psicodélico', 'psicodelico', 'rickenbacker', 'extremoduro', 'the police', 'creedence', 'canto del loco', 'tierra santa', 'linkin park', 'guitarra eléctrica', 'power pop', 'def con dos', 'lois', 'banda de rock', 'versiones', 'tributo', 'tributo a', 'banda de versiones'] },
  { label: 'Jazz', tag: 'JAZZ', color: '#f59e0b', keywords: ['jazz', 'swing', 'bebop', 'saxo', 'saxofón', 'cuarteto de jazz', 'trío de jazz', 'd’rivera', 'chris potter', 'improvisación', 'big band', 'bossa nova'] },
  { label: 'Blues', tag: 'BLUES', color: '#3b82f6', keywords: ['blues', 'rhythm and blues', 'r&b', 'mojothunder', 'armónica'] },
  { label: 'Soul / Funk', tag: 'SOUL / FUNK', color: '#eab308', keywords: ['soul', 'funk', 'funky', 'motown', 'gospel', 'derobert', 'groove', 'afrobeat'] },
  { label: 'Clásica', tag: 'CLÁSICA', color: '#6366f1', keywords: ['clásica', 'clasica', 'clásicos', 'clasicos', 'música clásica', 'musica clasica', 'filarmónica', 'filarmonica', 'sinfónica', 'sinfonica', 'sinfónico', 'sinfonico', 'sinfonía', 'sinfonia', 'orquesta', 'cámara', 'chamber', 'opera', 'ópera', 'coro', 'coral', 'polifónica', 'mozart', 'beethoven', 'bach', 'vivaldi', 'chopin', 'schubert', 'brahms', 'tchaikovsky', 'chaikovski', 'rachmaninoff', 'mahler', 'debussy', 'ravel', 'piano', 'violín', 'violin', 'violonchelo', 'chelo', 'cello', 'cuarteto de cuerda', 'sonata', 'concierto para', 'soprano', 'tenor', 'barítono', 'barroco', 'barroca', 'zarzuela', 'banda de música', 'recital', 'recital lírico', 'banda sonora', 'bso', 'arpa', 'flauta travesera'] },
  { label: 'Indie / Alternativo', tag: 'INDIE / ALT', color: '#10b981', keywords: ['indie', 'alternativo', 'alternative', 'shoegaze', 'post-punk', 'post punk', 'post-rock', 'psych', 'temples', 'lata gourmet', 'neo-psicodélico', 'the smiths', 'sobrezero', 'new wave', 'dream pop'] },
  { label: 'Punk', tag: 'PUNK', color: '#e11d48', keywords: ['punk', 'punk rock', 'hardcore', 'motosierras', 'zumbidos', 'gbh', 'kamikazes', 'insurrectos', 'kalumnia', 'nerve agent', 'ska-punk'] },
  { label: 'Metal / Heavy', tag: 'METAL / HEAVY', color: '#7c3aed', keywords: ['metal', 'heavy', 'heavy metal', 'thrash', 'death metal', 'black metal', 'metalcore', 'nu metal', 'metallica', 'system of a down', 'alien steel', 'bloodorn'] },
  { label: 'Pop', tag: 'POP', color: '#ec4899', keywords: ['pop', 'synthpop', 'synth pop', 'techno pop', 'melódico', 'mercedes cañas', 'bombai', 'ruslana', 'éxitos', 'pop español', 'indie pop'] },
  { label: 'Urbano / Rap', tag: 'URBANO / RAP', color: '#8b5cf6', keywords: ['rap', 'hip hop', 'hip-hop', 'hiphop', 'trap', 'urbano', 'urbana', 'reguetón', 'regueton', 'reggaeton', 'flow 2000', 'abhir', 'l\'haine', 'lhaine', 'ziro', 'freestyle'] },
  { label: 'Electrónica', tag: 'ELECTRÓNICA', color: '#06b6d4', keywords: ['electrónica', 'electronica', 'electronic', 'house', 'techno', 'dj', 'dj set', 'club', 'fiesta', 'party', 'edm', 'ambient', 'experimental', 'acid house', 'trip hop', 'sintetizador', 'darkwave', 'industrial', 'drum and bass', 'trance'] },
  { label: 'Flamenco', tag: 'FLAMENCO', color: '#f97316', keywords: ['flamenco', 'flamenca', 'guitarra flamenca', 'baile flamenco', 'cantaor', 'cantaora', 'copla', 'rumba', 'cante', 'tablao', 'guitarra española', 'jondura', 'estopa', 'melendi'] },
  { label: 'Folk / Cantautor', tag: 'FOLK / CANTAUTOR', color: '#84cc16', keywords: ['folk', 'cantautor', 'canción de autor', 'trova', 'acústico', 'acustico', 'acoustic', 'tradicional', 'jota', 'celta', 'raíz', 'country', 'bluegrass', 'rupatrupa', 'bladimir ros'] },
  { label: 'Latino / Mestizaje', tag: 'LATINO / SKA', color: '#14b8a6', keywords: ['salsa', 'bachata', 'cumbia', 'merengue', 'reggae', 'ska', 'latino', 'balkan', 'balcánica', 'gypsy', 'tango', 'bolero', 'irregular roots', 'mestizaje'] }
];

function matchStyleRule(text) {
  const norm = normalizeText(text || '');
  if (!norm) return '';
  for (const rule of STYLE_DETECTION_RULES) {
    for (const kw of rule.keywords) {
      const kwNorm = normalizeText(kw);
      const rgx = new RegExp(`(^|[^a-z0-9])${kwNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i');
      if (rgx.test(norm)) {
        return rule.label;
      }
    }
  }
  return '';
}

function extractStyleFromDescription(title, descriptionText) {
  // Priorizar el título explícito del concierto antes que el texto largo de la página
  const fromTitle = matchStyleRule(title);
  if (fromTitle) return fromTitle;
  return matchStyleRule(descriptionText);
}

function resolveStyleTagAndColor(styleLabel) {
  if (!styleLabel) {
    return {
      styleName: 'Otros / Sin especificar',
      styleTag: 'SIN ESPECIFICAR',
      styleColor: '#64748b'
    };
  }
  const found = STYLE_DETECTION_RULES.find(r => r.label === styleLabel);
  if (found) {
    return {
      styleName: found.label,
      styleTag: found.tag,
      styleColor: found.color
    };
  }
  return {
    styleName: styleLabel,
    styleTag: styleLabel.toUpperCase(),
    styleColor: '#6366f1'
  };
}

function cleanArtistOrGroupName(rawTitle) {
  return (rawTitle || '')
    .replace(/&#8211;/g, '–')
    .replace(/&#038;/g, '&')
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s+en\s+(concierto|zaragoza|sala\s+.*)$/i, '')
    .replace(/^concierto\s+(de\s+)?/i, '')
    .trim();
}

/**
 * Crea una huella normalizada del nombre del artista/grupo para evitar duplicar el mismo concierto
 * cuando llega tanto desde locozaragozadiscoteca.com como desde vivezaragoza.es o aragonenvivo.com
 */
function buildArtistDedupFingerprint(rawTitle) {
  const norm = normalizeText(cleanArtistOrGroupName(rawTitle))
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(tributo|homenaje)\s+a\b.*$/g, ' ')
    .replace(/\+.*$/g, ' ')
    .replace(/\b(tributo|homenaje|concierto|gira|tour|festival|zaragoza|madrid|presenta|en\s+vivo|entrada\s+libre)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return norm.split(/\s+/).slice(0, 3).join(' ');
}

function classifyShowTypeFromText(title, text, fallbackType) {
  const norm = normalizeText(`${title} ${text}`);

  if (/\bmusical(es|s)?\b/.test(norm) || norm.includes('teatro') || norm.includes('theatre') || norm.includes('theater') || norm.includes('zarzuela') || norm.includes('cabaret') || norm.includes('comedia') || norm.includes('comedy') || norm.includes('stand up') || norm.includes('escena') || norm.includes('monologo') || norm.includes('dramaturgia') || norm.includes('ballet') || norm.includes('opera') || norm.includes('muestra internacional de teatro')) {
    return 'Teatro';
  }
  if (norm.includes('cine') || norm.includes('cinema') || norm.includes('filmoteca') || norm.includes('pelicula') || norm.includes('movie') || norm.includes('film') || norm.includes('screening') || norm.includes('proyeccion') || norm.includes('cortometraje') || norm.includes('documental')) {
    return 'Cine';
  }
  if (norm.includes('exposicion') || norm.includes('exhibition') || norm.includes('exposition') || norm.includes('exposicao') || norm.includes('mostra') || norm.includes('muestra de arte') || norm.includes('museo') || norm.includes('museum') || norm.includes('musee') || norm.includes('galeria') || norm.includes('gallery') || norm.includes('pintura') || norm.includes('escultura') || norm.includes('fotografia')) {
    return 'Exposiciones';
  }
  if (norm.includes('concierto') || norm.includes('concert') || norm.includes('live music') || /\bgig\b/.test(norm) || norm.includes('musica') || norm.includes('music') || norm.includes('rock') || norm.includes('jazz') || norm.includes('pop') || norm.includes('orquesta') || norm.includes('orchestra') || norm.includes('banda') || norm.includes('acustico') || norm.includes('recital') || norm.includes('auditorio') || norm.includes('coro') || norm.includes('flamenco') || norm.includes('tributo')) {
    return 'Conciertos';
  }
  if (fallbackType && VALID_SHOW_TYPES.includes(fallbackType)) {
    return fallbackType;
  }
  return null;
}

async function fetchHtmlWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Upgrade-Insecure-Requests': '1'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    const buf = await res.arrayBuffer();
    if (/iso-8859|latin1|windows-1252/i.test(ct)) {
      return new TextDecoder('windows-1252').decode(buf);
    }
    const utf8 = new TextDecoder('utf-8').decode(buf);
    if (/charset=["']?(iso-8859-1|windows-1252)/i.test(utf8.slice(0, 1500))) {
      return new TextDecoder('windows-1252').decode(buf);
    }
    return utf8;
  } finally {
    clearTimeout(timer);
  }
}

function getCleanHostname(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '');
  } catch (_) {
    return 'web';
  }
}

/**
 * Escanea directamente la página oficial de La Casa del Loco / Loco Zaragoza:
 * https://www.locozaragozadiscoteca.com/
 * Asigna el TAG [LOCO ZARAGOZA] y extrae todos los conciertos de 2026 y 2027 con su enlace directo de entradas/info.
 */

async function scrapeAdiccine(targetUrl, city, referenceDate) {
  const events = [];
  const seenKeys = new Set();
  const monthsMap = {
    ene: 1, enero: 1,
    feb: 2, febrero: 2,
    mar: 3, marzo: 3,
    abr: 4, abril: 4,
    may: 5, mayo: 5,
    jun: 6, junio: 6,
    jul: 7, julio: 7,
    ago: 8, agosto: 8,
    sep: 9, sept: 9, septiembre: 9, setiembre: 9,
    oct: 10, octubre: 10,
    nov: 11, noviembre: 11,
    dic: 12, diciembre: 12
  };
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const cityNorm = norm(city);
  const cityAliases = [cityNorm];
  if (cityNorm.includes('barcelona')) cityAliases.push('bcn');
  if (cityNorm.includes('vigo')) cityAliases.push('vigo');
  if (cityNorm.includes('coruna')) cityAliases.push('coruna');

  try {
    const html = await fetchHtmlWithTimeout(targetUrl, 10000);
    const $ = cheerio.load(html);
    const detailUrls = [];
    const seenUrls = new Set();

    $('a[href]').each((_, el) => {
      const href = String($(el).attr('href') || '').trim();
      if (!href || !/adiccine\.net\/eventos\/[^/]+\/?$/i.test(href)) return;
      const abs = href.startsWith('http') ? href : new URL(href, targetUrl).href;
      if (!seenUrls.has(abs)) {
        seenUrls.add(abs);
        detailUrls.push(abs);
      }
    });

    const refYear = referenceDate.getFullYear();
    const refMonth = referenceDate.getMonth() + 1;
    const refDay = referenceDate.getDate();

    const results = await Promise.allSettled(
      detailUrls.slice(0, 30).map(async detailUrl => {
        const dHtml = await fetchHtmlWithTimeout(detailUrl, 9000);
        const $d = cheerio.load(dHtml);
        const title = $d('h1').first().text().replace(/\s+/g, ' ').trim();
        if (!title) return null;

        const bodyText = $d('body').text().replace(/\s+/g, ' ').trim();
        const startIdx = bodyText.indexOf(title);
        const slice = startIdx >= 0 ? bodyText.slice(startIdx, startIdx + 1600) : bodyText;

        const lugarMatch = slice.match(/Lugar\s+(.+?)\s+(?=D[ií]a\b|Hora\b|Comprar\b|Organiza\b|$)/i);
        const venueRaw = lugarMatch ? lugarMatch[1].trim() : '';
        const diaMatch = slice.match(/D[ií]a\s+(\d{1,2})\s+([A-Za-zÁÉÍÓÚáéíóúñÑ]+)(?:\s+(\d{4}))?/i);
        if (!diaMatch) return null;

        const day = Number(diaMatch[1]);
        const monKey = norm(diaMatch[2]).replace(/[^a-z]/g, '');
        const month = monthsMap[monKey] || monthsMap[monKey.slice(0, 3)];
        if (!month || !day) return null;

        let year = diaMatch[3] ? Number(diaMatch[3]) : refYear;
        if (!diaMatch[3]) {
          // Si la fecha (día/mes) queda > 60 días atrás en refYear, asumir el año siguiente
          const diffDays = (month - refMonth) * 30 + (day - refDay);
          if (diffDays < -60) year = refYear + 1;
        }
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

        const horaMatch = slice.match(/Hora\s+(\d{1,2}:\d{2})/i);
        const timeStr = horaMatch ? horaMatch[1].padStart(5, '0') : '19:30';

        // Filtrar por ciudad si se especificó ciudad
        const combinedLoc = norm(`${title} ${venueRaw}`);
        const matchesCity = cityAliases.some(a => a && combinedLoc.includes(a)) || combinedLoc.includes('varias localidades');
        if (cityNorm && !matchesCity) return null;

        let ticketUrl = detailUrl;
        let isTicketUrl = false;
        $d('a[href]').each((_, aEl) => {
          const aTxt = norm($d(aEl).text());
          const aHref = String($d(aEl).attr('href') || '').trim();
          if (aHref && aHref.startsWith('http') && !aHref.includes('adiccine.net/eventos/') && (aTxt.includes('comprar') || aTxt.includes('ticket') || aTxt.includes('entrada'))) {
            ticketUrl = aHref;
            isTicketUrl = true;
            return false;
          }
        });

        const cleanVenue = venueRaw || 'Adiccine';
        const dedupKey = `${title.toLowerCase()}|${dateStr}|${timeStr}`;
        if (seenKeys.has(dedupKey)) return null;
        seenKeys.add(dedupKey);

        return {
          id: `adiccine-${Buffer.from(dedupKey).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          date: dateStr,
          time: timeStr,
          city: city || '',
          venue: cleanVenue,
          venueTag: 'ADICCINE',
          venueColor: '#f59e0b',
          url: ticketUrl,
          isTicketUrl,
          actionLabel: isTicketUrl ? 'Comprar entradas' : 'Ir a Más info',
          section: 'A',
          subType: 'Cine',
          hasOriginalSource: true,
          prioritySource: 2,
          sourceName: 'adiccine.net',
          price: 'Ver web'
        };
      })
    );

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) {
        events.push(r.value);
      }
    }
    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}


async function scrapeSongkick(targetUrl, city, referenceDate) {
  const events = [];
  const seenKeys = new Set();

  try {
    const refDayStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);
    const baseClean = targetUrl.split('#')[0];
    const hasPageParam = /[?&]page=\d+/i.test(baseClean);

    const firstHtml = await fetchHtmlWithTimeout(baseClean, 15000).catch(() => '');
    if (!firstHtml) {
      throw new Error('No se pudo descargar la página principal de Songkick');
    }

    const htmlPages = [firstHtml];
    if (!hasPageParam) {
      const $first = cheerio.load(firstHtml);
      let maxDetectedPage = 1;
      $first('.pagination a[href*="page="]').each((_, a) => {
        const m = String($first(a).attr('href') || '').match(/[?&]page=(\d+)/i);
        if (m) {
          const pNum = parseInt(m[1], 10);
          if (pNum > maxDetectedPage) maxDetectedPage = pNum;
        }
      });
      // Limitar a 40 páginas (~2000 eventos próximos) con concurrencia controlada
      const targetMaxPage = Math.min(Math.max(maxDetectedPage, 1), 40);
      const extraPageUrls = [];
      for (let p = 2; p <= targetMaxPage; p++) {
        extraPageUrls.push(`${baseClean}${baseClean.includes('?') ? '&' : '?'}page=${p}`);
      }
      if (extraPageUrls.length > 0) {
        const extraHtmls = await runWithConcurrency(
          extraPageUrls,
          6,
          u => fetchHtmlWithTimeout(u, 15000).catch(() => '')
        );
        htmlPages.push(...extraHtmls);
      }
    }

    for (const html of htmlPages) {
      if (!html) continue;
      const $ = cheerio.load(html);
      $('script[type="application/ld+json"]').each((_, scriptEl) => {
        try {
          const parsed = JSON.parse($(scriptEl).html() || '{}');
          const nodes = Array.isArray(parsed) ? parsed : [parsed];
          for (const node of nodes) {
            if (!node || !/^(?:Music)?Event$/i.test(String(node['@type'] || ''))) continue;
            if (/EventCancelled/i.test(String(node.eventStatus || ''))) continue;

            const startRaw = String(node.startDate || '').trim();
            const dateMatch = startRaw.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
            if (!dateMatch) continue;

            const dateStr = dateMatch[1];
            const [y, m, d] = dateStr.split('-').map(Number);
            const dateObj = new Date(y, m - 1, d, 12, 0, 0);
            if (dateObj.getTime() < refDayStart.getTime()) continue;

            const timeStr = dateMatch[2] || '';
            const rawUrl = String(node.url || targetUrl).split('?')[0];
            const dedupKey = `${rawUrl}|${dateStr}`;
            if (seenKeys.has(dedupKey)) continue;
            seenKeys.add(dedupKey);

            const rawVenue = String(node.location?.name || '').trim();
            let title = String(node.name || '').replace(/\s+/g, ' ').trim();
            if (rawVenue) {
              title = title.replace(new RegExp(`\\s*@\\s*${rawVenue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '').trim();
            } else {
              title = title.replace(/\s+@\s+[^@]+$/, '').trim();
            }
            if (!title || title.length < 2) continue;

            const performers = Array.isArray(node.performer) ? node.performer : (node.performer ? [node.performer] : []);
            const genres = performers.flatMap(p => Array.isArray(p?.genre) ? p.genre : (p?.genre ? [p.genre] : []));
            let musicStyle = '';
            for (const g of genres) {
              const mapped = mapExternalGenreToStyleLabel(String(g).replace(/_/g, ' '));
              if (mapped) {
                musicStyle = mapped;
                break;
              }
            }
            if (!musicStyle) {
              musicStyle = extractStyleFromDescription(title, String(node.description || ''));
            }

            const vMeta = resolveVenueTagAndColor(rawVenue, city);
            events.push({
              id: `sk-${Buffer.from(dedupKey).toString('base64').slice(0, 20)}`,
              title,
              artistName: cleanArtistOrGroupName(title),
              musicStyle,
              date: dateStr,
              time: timeStr,
              venue: vMeta.venueName,
              venueTag: vMeta.venueTag,
              venueColor: vMeta.venueColor,
              url: rawUrl,
              actionLabel: 'Ir a Más info',
              section: 'A',
              subType: 'Conciertos',
              hasOriginalSource: true,
              prioritySource: 2,
              sourceName: getCleanHostname(rawUrl),
              price: 'Ver web'
            });
          }
        } catch (_) {}
      });
    }

    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}

async function scrapeConciertosClub(targetUrl, city, referenceDate) {
  const events = [];
  const seenKeys = new Set();

  try {
    const html = await fetchHtmlWithTimeout(targetUrl, 25000);
    const $ = cheerio.load(html);

    $('.wrap').each((_, wrapEl) => {
      const $w = $(wrapEl);
      const $nombre = $w.find('a.nombre').first();
      const href = $nombre.attr('href');
      if (!href) return;

      const fullUrl = new URL(href, targetUrl).toString();
      const title = $nombre.text().replace(/\s+/g, ' ').trim();
      if (!title || title.length < 2) return;

      const wrapText = $w.text().replace(/\s+/g, ' ').trim();
      const dtMatch = wrapText.match(/(\d{2})\/(\d{2})\/(\d{2})\s*(\d{2}:\d{2})?/);

      let dateStr = '';
      let timeStr = extractTimeFromText(wrapText);

      if (dtMatch) {
        dateStr = `20${dtMatch[3]}-${dtMatch[2]}-${dtMatch[1]}`;
        if (dtMatch[4]) timeStr = dtMatch[4];
      } else {
        const dayHeader = (
          $w.closest('article').find('.tit_wrap').first().text() ||
          $w.closest('ul.list').prev().text() ||
          ''
        ).replace(/\s+/g, ' ').trim();
        if (!dayHeader) return;
        const parsedDate = parseSpanishDateText(dayHeader, href, referenceDate);
        dateStr = formatDateYMD(parsedDate);
      }

      const dedupKey = `${fullUrl}|${dateStr}`;
      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);

      const rawStyle = ($w.find('span.estilo').first().text() || '').replace(/^\s*\/\s*/, '').replace(/\s+/g, ' ').trim();
      const rawVenueFull = ($w.find('a.local').first().text() || '').replace(/\s+/g, ' ').trim();
      const rawVenue = rawVenueFull.split(/\.\s+/)[0].trim();

      const vMeta = resolveVenueTagAndColor(rawVenue, city);
      const musicStyle = extractStyleFromDescription(title, rawStyle) || mapExternalGenreToStyleLabel(rawStyle);

      events.push({
        id: `cc-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
        title,
        artistName: cleanArtistOrGroupName(title),
        musicStyle,
        date: dateStr,
        time: timeStr,
        venue: vMeta.venueName,
        venueTag: vMeta.venueTag,
        venueColor: vMeta.venueColor,
        url: fullUrl,
        actionLabel: 'Ir a Más info',
        section: 'A',
        subType: 'Conciertos',
        hasOriginalSource: true,
        prioritySource: 1,
        sourceName: getCleanHostname(fullUrl),
        price: 'Ver web'
      });
    });

    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}


async function scrapeZgzEnVivo(targetUrl, city, referenceDate) {
  const events = [];
  const seenKeys = new Set();

  try {
    const origin = new URL(targetUrl).origin;
    const pagesToFetch = new Set([targetUrl]);

    // Si es portada o raíz, descubrir páginas mensuales en /conciertos-zaragoza-por-meses/
    try {
      const parsed = new URL(targetUrl);
      if (parsed.pathname === '/' || parsed.pathname === '') {
        const monthsHtml = await fetchHtmlWithTimeout(`${origin}/conciertos-zaragoza-por-meses/`, 15000);
        const $m = cheerio.load(monthsHtml);
        $m('a[href]').each((_, a) => {
          const href = String($m(a).attr('href') || '').trim();
          if (/^\/conciertos-zaragoza-[a-z]+-\d{4}\/?$/i.test(href)) {
            pagesToFetch.add(new URL(href, origin).toString());
          }
        });
      }
    } catch {}

    const htmlPages = await Promise.all(
      Array.from(pagesToFetch).map(async (pageUrl) => {
        try {
          const html = await fetchHtmlWithTimeout(pageUrl, 20000);
          return { pageUrl, html };
        } catch {
          return { pageUrl, html: '' };
        }
      })
    );

    const todayYMD = formatDateYMD(referenceDate || new Date());

    for (const { pageUrl, html } of htmlPages) {
      if (!html) continue;
      const $ = cheerio.load(html);
      $('article.flyer').each((_, el) => {
        const $el = $(el);
        const $link = $el.find('h3 a[href]').first();
        const href = String($link.attr('href') || '').trim();
        if (!href) return;

        const fullUrl = new URL(href, pageUrl).toString();
        const title = $link.text().replace(/\s+/g, ' ').trim();
        if (!title || title.length < 2) return;

        const dtAttr = String($el.find('time.date').first().attr('datetime') || '').trim();
        const dtMatch = dtAttr.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
        let dateStr = dtMatch ? dtMatch[1] : '';
        let timeStr = dtMatch && dtMatch[2] ? dtMatch[2] : '';

        if (!dateStr) {
          const urlDateMatch = href.match(/(\d{4}-\d{2}-\d{2})\/?$/);
          if (urlDateMatch) dateStr = urlDateMatch[1];
        }
        if (!dateStr || dateStr < todayYMD) return;

        if (!timeStr) {
          const metaTime = $el.find('p.meta time').first().text().trim();
          timeStr = extractTimeFromText(metaTime || $el.text()) || '21:00';
        }

        const dedupKey = `${fullUrl}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const rawVenue = $el.find('p.venue').first().text().replace(/\s+/g, ' ').trim();
        const vMeta = resolveVenueTagAndColor(rawVenue, city);
        const rawStyleBadge = $el.find('.est').first().text().replace(/\s+/g, ' ').trim();
        const musicStyle = extractStyleFromDescription(title, `${rawVenue} ${rawStyleBadge}`);
        const rawPriceBadge = $el.find('.gratis-t, .precio').first().text().replace(/\s+/g, ' ').trim();
        const rawLibreText = $el.find('footer.links a.es-libre').first().text().replace(/\s+/g, ' ').trim();
        const priceText = rawPriceBadge || rawLibreText || 'Ver web';

        events.push({
          id: `zgz-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          actionLabel: 'Ir a Más info',
          section: 'A',
          subType: 'Conciertos',
          hasOriginalSource: true,
          prioritySource: 1,
          sourceName: 'zgzenvivo.es',
          price: priceText,
          isFree: isFreeEventPrice(priceText, rawLibreText)
        });
      });
    }

    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}
function resolveFestivalTagAndColor(rawName) {
  let clean = String(rawName || 'Festival').replace(/\s+/g, ' ').trim();
  if (clean.includes('|')) {
    const parts = clean.split('|').map(p => p.trim()).filter(Boolean);
    const nonGeneric = parts.find(p => !/^(conciertos|agenda|eventos|programaci[oó]n|inicio|home)$/i.test(p));
    clean = nonGeneric || parts[0] || clean;
  }
  clean = clean.replace(/\s+-\s+.*$/, '').trim();
  const norm = normalizeText(clean);
  let hash = 0;
  for (let i = 0; i < norm.length; i++) {
    hash = (hash * 31 + norm.charCodeAt(i)) >>> 0;
  }
  const color = VENUE_COLOR_PALETTE[hash % VENUE_COLOR_PALETTE.length];
  const tag = clean.toUpperCase().slice(0, 22).trim() || 'FESTIVAL';
  return { festivalName: clean, festivalTag: tag, festivalColor: color };
}

function eventMatchesCity(locationText, targetCity) {
  const cityNorm = normalizeText(targetCity);
  if (!cityNorm) return true;
  return normalizeText(locationText).includes(cityNorm);
}

/**
 * Escanea una URL general de Festivales (multi-ciudad) y devuelve solo los conciertos que suceden en la ciudad seleccionada.
 */
async function scrapeFestivalUrl(targetUrl, targetCity, referenceDate) {
  const events = [];
  const seenKeys = new Set();

  try {
    const html = await fetchHtmlWithTimeout(targetUrl, 12000);
    const $ = cheerio.load(html);
    const h1Text = ($('h1').first().text() || '').replace(/\s+/g, ' ').trim();
    const titleTagText = ($('title').text() || '').replace(/\s+/g, ' ').trim();
    const isGenericH1 = /^(conciertos|agenda|eventos|programaci[oó]n|inicio|home)$/i.test(h1Text);
    const pageTitle = (!isGenericH1 && h1Text) ? h1Text : (titleTagText || h1Text || getCleanHostname(targetUrl));

    // 1. Extraer eventos desde Schema.org JSON-LD (Event / MusicEvent / Festival)
    $('script[type="application/ld+json"]').each((_, sEl) => {
      try {
        const parsed = JSON.parse($(sEl).html());
        const nodes = parsed['@graph'] ? parsed['@graph'] : (Array.isArray(parsed) ? parsed : [parsed]);
        for (const item of nodes) {
          const t = String(item['@type'] || '');
          if (!/Event|Festival/i.test(t) || !item.name) continue;

          const title = String(item.name).replace(/\s+/g, ' ').trim();
          const desc = String(item.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          const locObj = Array.isArray(item.location) ? item.location[0] : item.location;
          const locName = String(locObj?.name || '').trim();
          const locCity = typeof locObj?.address === 'string'
            ? locObj.address
            : [locObj?.address?.streetAddress, locObj?.address?.addressLocality, locObj?.address?.addressRegion]
                .filter(Boolean)
                .join(' ');
          const locationCheckStr = `${locCity} ${locName} ${title} ${desc} ${item.url || ''}`;
          if (!eventMatchesCity(locationCheckStr, targetCity)) continue;

          const itemUrl = item.url ? new URL(item.url, targetUrl).toString() : targetUrl;
          let dateStr = formatDateYMD(referenceDate);
          let timeStr = '20:00';
          if (item.startDate) {
            const m = String(item.startDate).match(/^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}:\d{2})/);
            if (m) {
              dateStr = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
              timeStr = m[4].padStart(5, '0');
            } else {
              dateStr = formatDateYMD(parseSpanishDateText(String(item.startDate), '', referenceDate));
            }
          }

          const dedupKey = `${itemUrl}|${dateStr}|${normalizeText(title)}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);

          const festSourceName = item.superEvent?.name || (/festival/i.test(title) ? title : pageTitle);
          const fMeta = resolveFestivalTagAndColor(festSourceName);
          const vMeta = resolveVenueTagAndColor(locName || locCity, targetCity);
          const musicStyle = extractStyleFromDescription(title, desc);

          events.push({
            id: `fest-${Buffer.from(itemUrl + title).toString('base64').slice(0, 18)}-${dateStr}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle,
            date: dateStr,
            time: timeStr,
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            isFestival: true,
            festivalName: fMeta.festivalName,
            festivalTag: fMeta.festivalTag,
            festivalColor: fMeta.festivalColor,
            url: itemUrl,
            actionLabel: 'Ir a Más info',
            section: 'A',
            subType: 'Conciertos',
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: getCleanHostname(itemUrl),
            price: item.offers?.price !== undefined ? (item.offers.price === 0 ? 'Gratis' : `${item.offers.price} €`) : 'Ver web'
          });
        }
      } catch (_) {}
    });

    // 2. Respaldo HTML si la página de festivales lista tarjetas/enlaces con fechas y ciudad
    if (events.length === 0) {
      $('article, .event, .card, .wrap, .item-evento, li').each((_, el) => {
        const $el = $(el);
        const text = $el.text().replace(/\s+/g, ' ').trim();
        if (text.length < 15 || text.length > 450) return;
        if (!eventMatchesCity(text, targetCity)) return;

        const $link = $el.find('a').first();
        const href = $link.attr('href');
        if (!href) return;
        const fullUrl = new URL(href, targetUrl).toString();
        const title = ($el.find('h2, h3, h4, .nombre, a').first().text() || '').replace(/\s+/g, ' ').trim();
        if (!title || title.length < 3) return;

        const dateObj = parseSpanishDateText(text, href, referenceDate);
        const dateStr = formatDateYMD(dateObj);
        const dedupKey = `${fullUrl}|${dateStr}|${normalizeText(title)}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const fMeta = resolveFestivalTagAndColor(/festival/i.test(title) ? title : pageTitle);
        const vMeta = resolveVenueTagAndColor(targetCity, targetCity);
        events.push({
          id: `fest-${Buffer.from(fullUrl + title).toString('base64').slice(0, 18)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: extractStyleFromDescription(title, text),
          date: dateStr,
          time: extractTimeFromText(text),
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          isFestival: true,
          festivalName: fMeta.festivalName,
          festivalTag: fMeta.festivalTag,
          festivalColor: fMeta.festivalColor,
          url: fullUrl,
          actionLabel: 'Ir a Más info',
          section: 'A',
          subType: 'Conciertos',
          hasOriginalSource: true,
          prioritySource: 2,
          sourceName: getCleanHostname(fullUrl),
          price: 'Ver web'
        });
      });
    }

    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}

async function scrapeGenericUrl(targetUrl, city, referenceDate) {
  const events = [];

  try {
    const html = await fetchHtmlWithTimeout(targetUrl, 9000);
    const $ = cheerio.load(html);

    // Extraer eventos estándar Schema.org JSON-LD sin navegación extra
    $('script[type="application/ld+json"]').each((_, sEl) => {
      try {
        const parsed = JSON.parse($(sEl).html());
        const nodes = parsed['@graph'] ? parsed['@graph'] : (Array.isArray(parsed) ? parsed : [parsed]);
        for (const item of nodes) {
          if (item['@type'] !== 'Event' || !item.name) continue;
          const title = String(item.name).replace(/\s+/g, ' ').trim();
          const desc = String(item.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          const itemUrl = item.url ? new URL(item.url, targetUrl).toString() : targetUrl;
          let dateStr = formatDateYMD(referenceDate);
          let timeStr = '20:00';
          if (item.startDate) {
            const m = String(item.startDate).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
            if (m) {
              dateStr = m[1];
              timeStr = m[2];
            } else {
              dateStr = formatDateYMD(parseSpanishDateText(String(item.startDate), '', referenceDate));
            }
          }
          const rawVenue = item.location?.name || '';
          const vMeta = resolveVenueTagAndColor(rawVenue, city);
          const showType = classifyShowTypeFromText(title, `${desc} ${rawVenue}`, 'Conciertos');
          const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, desc) : '';

          events.push({
            id: `gen-${Buffer.from(itemUrl + title).toString('base64').slice(0, 20)}-${dateStr}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle,
            date: dateStr,
            time: timeStr,
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            url: itemUrl,
            section: 'A',
            subType: showType || 'Conciertos',
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: getCleanHostname(itemUrl),
            price: item.offers?.price !== undefined ? (item.offers.price === 0 ? 'Gratis' : `${item.offers.price} €`) : 'Ver web'
          });
        }
      } catch (_) {}
    });

    return { ok: true, targetUrl, count: events.length, events };
  } catch (err) {
    return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
  }
}

function isFreeEventPrice(priceText, extraText = '') {
  const combined = `${String(priceText || '')} ${String(extraText || '')}`.trim();
  if (!combined) return false;
  if (/\b(gratis|gratuit[oa]s?|entrada\s+libre|acceso\s+libre|entrada\s+gratuita|acceso\s+gratuito|free\s+entry|libre\s+hasta\s+completar)\b/i.test(combined)) {
    return true;
  }
  const pOnly = String(priceText || '').trim();
  if (/^0+(?:[.,]0+)?\s*(?:€|eur|euros?)?$/i.test(pOnly)) {
    return true;
  }
  return false;
}

function filterEventsByUserProfile(candidateEvents, preferences, referenceDate) {
  const refStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);
  const oneYearLimit = addDays(refStart, 365);
  oneYearLimit.setHours(23, 59, 59, 999);

  const rawSelected = preferences?.A?.showTypes || VALID_SHOW_TYPES;
  const selectedShowTypes = rawSelected.map(normalizeShowType).filter(Boolean);
  const selectedVenueTags = preferences?.A?.selectedVenues || [];

  // Ordenar candidatos para que las fuentes directas de sala (prioritySource=1) se procesen primero que los agregadores
  const sortedCandidates = [...candidateEvents].sort((a, b) => (b.prioritySource || 0) - (a.prioritySource || 0));

  const accepted = [];
  const seenExactTitleKeys = new Set();
  const seenVenueArtistKeys = new Set();

  for (const ev of sortedCandidates) {
    if ((ev.sourceName || '').includes('bing.com') && ev.venueTag === 'OTROS ESCENARIOS') {
      continue;
    }

    const normalizedSub = normalizeShowType(ev.subType);
    if (!normalizedSub || !selectedShowTypes.includes(normalizedSub)) continue;

    if (normalizedSub === 'Conciertos' && Array.isArray(selectedVenueTags) && selectedVenueTags.length > 0) {
      if (!selectedVenueTags.includes(ev.venueTag)) continue;
    }

    const [y, m, d] = (ev.date || '').split('-').map(Number);
    const evDate = new Date(y, m - 1, d, 12, 0, 0);
    if (isNaN(evDate.getTime())) continue;

    if (evDate.getTime() < refStart.getTime() || evDate.getTime() > oneYearLimit.getTime()) {
      continue;
    }

    ev.subType = normalizedSub;
    ev.section = 'A';

    if (normalizedSub === 'Conciertos') {
      const sMeta = resolveStyleTagAndColor(ev.musicStyle);
      ev.styleTag = sMeta.styleTag;
      ev.styleColor = sMeta.styleColor;
    }

    // Deduplicación 1: Mismo día y título normalizado
    const titleKey = `${ev.date}|${normalizeText(ev.title).slice(0, 40)}`;
    if (seenExactTitleKeys.has(titleKey)) continue;

    // Deduplicación 2: Mismo día + misma Sala (TAG) + misma huella de Artista/Grupo
    const artistFp = buildArtistDedupFingerprint(ev.title);
    const venueArtistKey = `${ev.date}|${ev.venueTag || ''}|${artistFp}`;
    if (artistFp.length >= 3 && seenVenueArtistKeys.has(venueArtistKey)) {
      continue;
    }

    seenExactTitleKeys.add(titleKey);
    if (artistFp.length >= 3) {
      seenVenueArtistKeys.add(venueArtistKey);
    }

    if (typeof ev.isFree !== 'boolean') {
      ev.isFree = isFreeEventPrice(ev.price, ev.title);
    } else if (!ev.isFree && isFreeEventPrice(ev.price, ev.title)) {
      ev.isFree = true;
    }

    accepted.push(ev);
  }

  accepted.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  return accepted;
}

function extractVenuesCatalogByType(allEvents, showType) {
  const venueMap = new Map();
  for (const ev of allEvents) {
    if (normalizeShowType(ev.subType) !== showType) continue;
    const tag = ev.venueTag || 'OTROS ESCENARIOS';
    if (!venueMap.has(tag)) {
      venueMap.set(tag, {
        tag,
        name: ev.venue || tag,
        color: ev.venueColor || '#6366f1',
        count: 0
      });
    }
    venueMap.get(tag).count += 1;
  }
  return Array.from(venueMap.values()).sort((a, b) => b.count - a.count);
}

function extractConcertVenuesCatalog(allEvents) {
  return extractVenuesCatalogByType(allEvents, 'Conciertos');
}

function extractTheaterVenuesCatalog(allEvents) {
  return extractVenuesCatalogByType(allEvents, 'Teatro');
}

function extractExhibitionVenuesCatalog(allEvents) {
  return extractVenuesCatalogByType(allEvents, 'Exposiciones');
}

/**
 * Extrae el catálogo de Estilos Musicales detectados en las descripciones de los conciertos (con su TAG, Color y contador)
 */
function extractConcertStylesCatalog(allEvents) {
  const styleMap = new Map();
  for (const ev of allEvents) {
    if (normalizeShowType(ev.subType) !== 'Conciertos') continue;
    const sMeta = resolveStyleTagAndColor(ev.musicStyle);
    const tag = sMeta.styleTag;
    if (!styleMap.has(tag)) {
      styleMap.set(tag, {
        tag,
        name: sMeta.styleName,
        color: sMeta.styleColor,
        count: 0
      });
    }
    styleMap.get(tag).count += 1;
  }
  return Array.from(styleMap.values()).sort((a, b) => b.count - a.count);
}

function extractConcertFestivalsCatalog(allEvents) {
  const festMap = new Map();
  for (const ev of allEvents) {
    if (normalizeShowType(ev.subType) !== 'Conciertos' || !ev.isFestival) continue;
    const tag = ev.festivalTag || 'FESTIVAL';
    if (!festMap.has(tag)) {
      festMap.set(tag, {
        tag,
        name: ev.festivalName || tag,
        color: ev.festivalColor || '#ec4899',
        count: 0
      });
    }
    festMap.get(tag).count += 1;
  }
  return Array.from(festMap.values()).sort((a, b) => b.count - a.count);
}


const sharedScraperHelpers = {
  cheerio,
  SPANISH_MONTHS,
  normalizeText,
  isInvalidVenueString,
  resolveVenueTagAndColor,
  formatDateYMD,
  addDays,
  parseSpanishDateText,
  extractTimeFromText,
  extractStyleFromDescription,
  cleanArtistOrGroupName,
  classifyShowTypeFromText,
  fetchHtmlWithTimeout,
  getCleanHostname,
  mapExternalGenreToStyleLabel,
  runWithConcurrency
};

const createZaragozaScrapers = require('./scrapers/cities/zaragoza');
const createHuescaScrapers = require('./scrapers/cities/huesca');
const createMadridScrapers = require('./scrapers/cities/madrid');
const createBarcelonaScrapers = require('./scrapers/cities/barcelona');
const createBerlinScrapers = require('./scrapers/cities/berlin');

const zaragozaScrapers = createZaragozaScrapers(sharedScraperHelpers);
const huescaScrapers = createHuescaScrapers(sharedScraperHelpers);
const madridScrapers = createMadridScrapers(sharedScraperHelpers);
const barcelonaScrapers = createBarcelonaScrapers(sharedScraperHelpers);
const berlinScrapers = createBerlinScrapers(sharedScraperHelpers);

const cityScraperRegistry = new Map([
  ['zaragoza', zaragozaScrapers],
  ['huesca', huescaScrapers],
  ['teruel', zaragozaScrapers],
  ['madrid', madridScrapers],
  ['barcelona', barcelonaScrapers],
  ['berlin', berlinScrapers]
]);

function normalizeCitySlug(cityName) {
  return String(cityName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function getCityScraperModule(cityName) {
  const slug = normalizeCitySlug(cityName);
  if (!slug) return null;
  if (cityScraperRegistry.has(slug)) return cityScraperRegistry.get(slug);

  const cityFile = path.join(__dirname, 'scrapers', 'cities', `${slug}.js`);
  if (!fs.existsSync(cityFile)) {
    cityScraperRegistry.set(slug, null);
    return null;
  }

  const factory = require(cityFile);
  const instance = typeof factory === 'function' ? factory(sharedScraperHelpers) : factory;
  cityScraperRegistry.set(slug, instance);
  return instance;
}

const {
  scrapeLocoZaragoza,
  scrapeSalaLopez,
  scrapeRockAndBlues,
  scrapeAuditorioZaragoza,
  scrapeAragonEnVivo,
  scrapeViveZaragozaSection,
  scrapeViveZaragoza,
  scrapeFilmotecaZaragoza,
  scrapePlanetaCierzo,
  scrapeZaragenda
} = zaragozaScrapers;

const {
  scrapeEsMadrid,
  scrapeMadridEnVivo
} = madridScrapers;

const {
  scrapeGuiaBarcelona,
  scrapeTeatroYConciertosBarcelona
} = barcelonaScrapers;

const {
  scrapeVisitBerlin
} = berlinScrapers;

const DISTINCT_CONCERT_COLOR_PALETTE = [
  '#ef4444', // Rojo vivo
  '#3b82f6', // Azul
  '#10b981', // Esmeralda
  '#f59e0b', // Ámbar
  '#8b5cf6', // Violeta
  '#ec4899', // Rosa
  '#06b6d4', // Cian
  '#f97316', // Naranja
  '#84cc16', // Lima
  '#6366f1', // Índigo
  '#14b8a6', // Turquesa
  '#d946ef', // Fucsia
  '#eab308', // Amarillo
  '#0ea5e9', // Azul cielo
  '#22c55e', // Verde
  '#a855f7'  // Púrpura
];

const GRAYSCALE_VENUE_PALETTE = [
  '#f8fafc', // Casi blanco (más conciertos bajo el umbral)
  '#e2e8f0',
  '#cbd5e1',
  '#94a3b8',
  '#64748b',
  '#475569'  // Gris oscuro (menos conciertos)
];

function assignConcertVenueColorsByVolume(events, options = {}) {
  if (!Array.isArray(events)) return {};
  const threshold = Math.max(1, Number(options.colorThreshold) || 10);
  const customColors = (options.customVenueColors && typeof options.customVenueColors === 'object')
    ? options.customVenueColors
    : {};

  const counts = new Map();
  for (const ev of events) {
    if (!ev || ev.subType !== 'Conciertos') continue;
    const tag = String(ev.venueTag || ev.venue || '').trim();
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) || 0) + 1);
  }

  const sortedVenues = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  const colorMap = {};
  let vividIdx = 0;

  for (const [tag, count] of sortedVenues) {
    const custom = customColors[tag];
    if (typeof custom === 'string' && /^#[0-9a-f]{6}$/i.test(custom.trim())) {
      colorMap[tag] = custom.trim();
      continue;
    }
    if (count >= threshold) {
      colorMap[tag] = DISTINCT_CONCERT_COLOR_PALETTE[vividIdx % DISTINCT_CONCERT_COLOR_PALETTE.length];
      vividIdx += 1;
    } else {
      const ratio = threshold <= 2 ? 1 : (count - 1) / Math.max(1, threshold - 2);
      const grayIdx = Math.min(
        GRAYSCALE_VENUE_PALETTE.length - 1,
        Math.max(0, Math.round((1 - ratio) * (GRAYSCALE_VENUE_PALETTE.length - 1)))
      );
      colorMap[tag] = GRAYSCALE_VENUE_PALETTE[grayIdx];
    }
  }

  for (const ev of events) {
    if (!ev || ev.subType !== 'Conciertos') continue;
    const tag = String(ev.venueTag || ev.venue || '').trim();
    if (tag && colorMap[tag]) {
      ev.venueColor = colorMap[tag];
    }
  }

  if (Array.isArray(options.concertVenues)) {
    for (const v of options.concertVenues) {
      if (v && v.tag && colorMap[v.tag]) {
        v.color = colorMap[v.tag];
      }
    }
  }

  return colorMap;
}

async function runCalendarUpdate({ cityConfig, festivalUrls = [], preferences, userEmail, referenceDate = new Date() }) {
  const logs = [];
  const city = cityConfig.name || 'Zaragoza';
  const urls = Array.isArray(cityConfig.urls)
    ? cityConfig.urls.map(u => String(u || '').trim()).filter(Boolean)
    : [];
  const cleanFestivalUrls = Array.isArray(festivalUrls)
    ? festivalUrls.map(u => String(u || '').trim()).filter(Boolean)
    : [];

  const rawSelected = preferences?.A?.showTypes || VALID_SHOW_TYPES;
  const selectedShowTypes = [...new Set(rawSelected.map(normalizeShowType).filter(Boolean))];

  if (userEmail) {
    logs.push(`👤 Usuario Google activo (Agenda e IA): ${userEmail}`);
  }
  logs.push(`🚀 Iniciando búsqueda de Espectáculos (A) para ${city}`);
  logs.push(`🔗 URLs configuradas para ${city}: ${urls.join(', ') || 'Ninguna'}`);
  if (cleanFestivalUrls.length > 0) {
    logs.push(`🎪 URLs generales de Festivales: ${cleanFestivalUrls.join(', ')}`);
  }
  logs.push(`🎭 Tipos seleccionados: ${selectedShowTypes.join(', ') || 'Ninguno'}`);

  if (selectedShowTypes.length === 0 || (urls.length === 0 && cleanFestivalUrls.length === 0)) {
    if (urls.length === 0 && cleanFestivalUrls.length === 0) {
      logs.push(`⚠️ No hay URLs definidas en la caja de "URLs principales para esta ciudad".`);
    }
    return {
      updatedAt: new Date().toISOString(),
      city,
      referenceDate: formatDateYMD(referenceDate),
      oneYearHorizon: formatDateYMD(addDays(referenceDate, 365)),
      totalScanned: 0,
      totalMatched: 0,
      logs,
      concertVenues: [],
      theaterVenues: [],
      exhibitionVenues: [],
      concertStyles: [],
      concertFestivals: [],
      events: []
    };
  }

  const allCollected = [];

  const scrapeResults = await Promise.all(
    urls.map(async (rawUrl) => {
      const cleanBase = rawUrl.replace(/\/$/, '');

      const cityModule = getCityScraperModule(city);
      if (cityModule && typeof cityModule.tryScrape === 'function') {
        const cityResult = await cityModule.tryScrape(cleanBase, rawUrl, selectedShowTypes, city, referenceDate);
        if (cityResult) return cityResult;
      }

      if (cleanBase.includes('adiccine.net')) {
        const res = await scrapeAdiccine(rawUrl, city, referenceDate);
        return { label: 'Adiccine', res };
      }
      if (cleanBase.includes('songkick.com')) {
        const res = await scrapeSongkick(rawUrl, city, referenceDate);
        return { label: 'Songkick', res };
      }
      if (cleanBase.includes('zgzenvivo.es')) {
        const res = await scrapeZgzEnVivo(rawUrl, city, referenceDate);
        return { label: 'ZGZ en vivo', res };
      }
      if (cleanBase.includes('conciertos.club') || cleanBase.includes('escenaensevilla.es') || cleanBase.includes('conciertosengranada.es')) {
        const res = await scrapeConciertosClub(rawUrl, city, referenceDate);
        const label = cleanBase.includes('escenaensevilla.es')
          ? 'Escena en Sevilla'
          : (cleanBase.includes('conciertosengranada.es') ? 'Conciertos en Granada' : 'Conciertos.club');
        return { label, res };
      }
      const res = await scrapeGenericUrl(rawUrl, city, referenceDate);
      return { label: getCleanHostname(rawUrl), res };
    })
  );

  for (const { label, res } of scrapeResults) {
    if (res.ok) {
      logs.push(`✓ Escaneado ${label} (${res.targetUrl}): ${res.count} eventos extraídos`);
      allCollected.push(...res.events);
    } else {
      logs.push(`⚠ Aviso en ${label} (${res.targetUrl}): ${res.error}`);
    }
  }

  // Escanear siempre el apartado general de Festivales y filtrar los que suceden en la ciudad seleccionada
  if (cleanFestivalUrls.length > 0 && selectedShowTypes.includes('Conciertos')) {
    const festResults = await Promise.all(
      cleanFestivalUrls.map(fUrl => scrapeFestivalUrl(fUrl, city, referenceDate))
    );
    for (const fr of festResults) {
      if (fr.ok) {
        logs.push(`🎪 Escaneado Festival (${fr.targetUrl}) para ${city}: ${fr.count} eventos en esta ciudad`);
        allCollected.push(...fr.events);
      } else {
        logs.push(`⚠ Aviso en Festival (${fr.targetUrl}): ${fr.error}`);
      }
    }
  }

  // Resolver una única vez la ficha de Vive Zaragoza (fecha, hora, lugar "Dónde", precio y enlace directo Más info / Comprar entradas)
  const vzEvents = allCollected.filter(e => e.url && e.url.includes('vivezaragoza.es/hoy/evento/'));
  if (vzEvents.length > 0) {
    await runWithConcurrency(vzEvents, 20, async (ev) => {
      const det = await fetchEventDetailOnClick(ev.url);
      ev.url = det.actionUrl || ev.url;
      ev.actionLabel = det.actionLabel || 'Ir a Más info';
      ev.sourceName = getCleanHostname(ev.url);
      if (det.date) ev.date = det.date;
      if (det.time) ev.time = det.time;
      if (det.price) ev.price = det.price;
      if (det.venue && !isInvalidVenueString(det.venue)) {
        const vMeta = resolveVenueTagAndColor(det.venue, city);
        ev.venue = vMeta.venueName;
        ev.venueTag = vMeta.venueTag;
        ev.venueColor = vMeta.venueColor;
      }
      if (ev.subType === 'Conciertos' && !ev.musicStyle && det.description) {
        const cleanVenue = ev.venue && !ev.venue.startsWith('Otros Escenarios') ? ev.venue : '';
        const textForStyle = cleanVenue ? det.description.split(cleanVenue).join(' ') : det.description;
        const fromDesc = extractStyleFromDescription(ev.title, textForStyle);
        if (fromDesc) ev.musicStyle = fromDesc;
      }
    });
  }

  // Clasificar estilos musicales con IA
  if (selectedShowTypes.includes('Conciertos')) {
    const aiStats = await classifyConcertStylesWithAI(allCollected, city);
    logs.push(`🤖 IA Estilos Musicales: ${aiStats.classified} conciertos catalogados (${aiStats.viaAi} por IA, ${aiStats.totalConcerts - aiStats.classified} sin especificar).`);
  }

  const allShowFiltered = filterEventsByUserProfile(
    allCollected,
    { A: { showTypes: selectedShowTypes, selectedVenues: [] } },
    referenceDate
  );
  const concertVenues = extractConcertVenuesCatalog(allShowFiltered);
  assignConcertVenueColorsByVolume(allCollected, {
    colorThreshold: cityConfig?.colorThreshold,
    customVenueColors: cityConfig?.customVenueColors,
    concertVenues
  });
  const theaterVenues = extractTheaterVenuesCatalog(allShowFiltered);
  const exhibitionVenues = extractExhibitionVenuesCatalog(allShowFiltered);
  const concertStyles = extractConcertStylesCatalog(allShowFiltered);
  const concertFestivals = extractConcertFestivalsCatalog(allShowFiltered);
  logs.push(`🎸 Salas con conciertos detectadas: ${concertVenues.map(v => `[${v.tag}: ${v.count}]`).join(', ')}`);
  if (concertFestivals.length > 0) {
    logs.push(`🎪 Festivales en ${city}: ${concertFestivals.map(f => `[${f.tag}: ${f.count}]`).join(', ')}`);
  }
  logs.push(`🎭 Teatros / Salas detectadas: ${theaterVenues.map(v => `[${v.tag}: ${v.count}]`).join(', ')}`);
  logs.push(`🖼️ Salas de Exposiciones detectadas: ${exhibitionVenues.map(v => `[${v.tag}: ${v.count}]`).join(', ')}`);
  logs.push(`🎵 Estilos musicales detectados en la descripción: ${concertStyles.map(s => `[${s.tag}: ${s.count}]`).join(', ')}`);

  const finalEvents = filterEventsByUserProfile(allCollected, preferences, referenceDate);
  logs.push(`🎯 Total eventos únicos añadidos al calendario (sin duplicados): ${finalEvents.length}`);

  return {
    updatedAt: new Date().toISOString(),
    city,
    referenceDate: formatDateYMD(referenceDate),
    oneYearHorizon: formatDateYMD(addDays(referenceDate, 365)),
    totalScanned: allCollected.length,
    totalMatched: finalEvents.length,
    concertVenues,
    theaterVenues,
    exhibitionVenues,
    concertStyles,
    concertFestivals,
    logs,
    events: finalEvents
  };
}

const clickedDetailCache = new Map();
const artistGenreCache = new Map();

function mapExternalGenreToStyleLabel(genreRaw) {
  const g = normalizeText(genreRaw);
  if (!g) return '';
  if (g.includes('rock') || g.includes('grunge') || g.includes('rockabilly')) return 'Rock';
  if (g.includes('jazz') || g.includes('swing') || g.includes('bossa')) return 'Jazz';
  if (g.includes('blues')) return 'Blues';
  if (g.includes('soul') || g.includes('funk') || g.includes('r&b') || g.includes('gospel')) return 'Soul / Funk';
  if (g.includes('classical') || g.includes('clasica') || g.includes('opera') || g.includes('orchestra')) return 'Clásica';
  if (g.includes('alternative') || g.includes('indie') || g.includes('shoegaze') || g.includes('new wave')) return 'Indie / Alternativo';
  if (g.includes('punk') || g.includes('hardcore')) return 'Punk';
  if (g.includes('metal') || g.includes('heavy')) return 'Metal / Heavy';
  if (g.includes('pop') || g.includes('synth')) return 'Pop';
  if (g.includes('hip-hop') || g.includes('hip hop') || g.includes('rap') || g.includes('trap') || g.includes('urbano') || g.includes('reggaeton')) return 'Urbano / Rap';
  if (g.includes('electronic') || g.includes('electronica') || g.includes('dance') || g.includes('house') || g.includes('techno') || g.includes('ambient')) return 'Electrónica';
  if (g.includes('flamenco') || g.includes('rumba') || g.includes('copla')) return 'Flamenco';
  if (g.includes('folk') || g.includes('singer/songwriter') || g.includes('cantautor') || g.includes('country') || g.includes('acoustic')) return 'Folk / Cantautor';
  if (g.includes('latin') || g.includes('salsa') || g.includes('reggae') || g.includes('ska') || g.includes('cumbia')) return 'Latino / Mestizaje';
  return '';
}

function extractArtistQueryForAI(rawTitle) {
  let clean = cleanArtistOrGroupName(rawTitle || '');
  const tributeMatch = clean.match(/tributo\s+a\s+([^()]+)/i) || clean.match(/homenaje\s+a\s+([^()]+)/i);
  if (tributeMatch) {
    clean = tributeMatch[1].trim();
  }
  clean = clean
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(en\s+zaragoza|concierto|gira|tour|presenta|ciclo|festival|202\d)\b/gi, ' ')
    .split(/[-–|+:]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  return clean;
}

async function lookupArtistGenreWithItunes(artistName) {
  const query = extractArtistQueryForAI(artistName);
  if (!query || query.length < 2) return '';
  if (artistGenreCache.has(query)) return artistGenreCache.get(query);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2800);
    const res = await fetch(
      `https://itunes.apple.com/search?entity=musicArtist&limit=1&term=${encodeURIComponent(query)}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
      }
    );
    clearTimeout(timer);
    if (!res.ok) {
      artistGenreCache.set(query, '');
      return '';
    }
    const json = await res.json();
    const primaryGenre = json?.results?.[0]?.primaryGenreName || '';
    const mapped = mapExternalGenreToStyleLabel(primaryGenre);
    artistGenreCache.set(query, mapped);
    return mapped;
  } catch (_) {
    artistGenreCache.set(query, '');
    return '';
  }
}

async function batchClassifyWithGemini(concerts) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || concerts.length === 0) return new Map();

  const validStyles = STYLE_DETECTION_RULES.map(r => r.label);
  const items = concerts.slice(0, 180).map((c, idx) => `${idx}: ${c.title}`).join('\n');
  const prompt = `Clasifica cada concierto de esta lista en UNO de estos estilos exactos: ${validStyles.join(', ')}. Si no estás seguro, pon "". Responde SOLO un JSON objeto {"0": "Estilo", ...}.\n\n${items}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );
    clearTimeout(timer);
    if (!res.ok) return new Map();
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);
    const out = new Map();
    for (const [k, v] of Object.entries(parsed)) {
      if (validStyles.includes(v)) out.set(Number(k), v);
    }
    return out;
  } catch (_) {
    return new Map();
  }
}

async function runWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function classifyConcertStylesWithAI(events, city = 'Zaragoza') {
  const concerts = events.filter(e => normalizeShowType(e.subType) === 'Conciertos');

  // 1. Corregir sala si quedó en "Otros escenarios" leyendo el campo "Dónde" en la ficha de Vive Zaragoza
  const unknownVenueVz = concerts.filter(
    e => e.venueTag === 'OTROS ESCENARIOS' && e.url && e.url.includes('vivezaragoza.es/hoy/evento/')
  );
  if (unknownVenueVz.length > 0) {
    await runWithConcurrency(unknownVenueVz, 12, async (ev) => {
      const det = await fetchEventDetailOnClick(ev.url);
      if (det.venue && !isInvalidVenueString(det.venue)) {
        const vMeta = resolveVenueTagAndColor(det.venue, city);
        ev.venue = vMeta.venueName;
        ev.venueTag = vMeta.venueTag;
        ev.venueColor = vMeta.venueColor;
      }
    });
  }

  // 2. Clasificar estilos pendientes con IA (Gemini si hay GEMINI_API_KEY + base musical inteligente iTunes)
  const pending = concerts.filter(e => !e.musicStyle);
  let viaAi = 0;

  if (pending.length > 0) {
    const geminiMap = await batchClassifyWithGemini(pending);
    geminiMap.forEach((styleLabel, idx) => {
      if (pending[idx] && styleLabel) {
        pending[idx].musicStyle = styleLabel;
        viaAi++;
      }
    });

    const stillPending = pending.filter(e => !e.musicStyle);
    await runWithConcurrency(stillPending, 20, async (ev) => {
      const style = await lookupArtistGenreWithItunes(ev.title);
      if (style) {
        ev.musicStyle = style;
        viaAi++;
      }
    });

    // 3. Para los que sigan sin estilo, leer la descripción o campo Estilo de la ficha del evento antes de dejar "Sin especificar"
    const stillUnclassified = pending.filter(e => !e.musicStyle && e.url && /^https?:\/\//i.test(e.url)).slice(0, 400);
    if (stillUnclassified.length > 0) {
      await runWithConcurrency(stillUnclassified, 20, async (ev) => {
        try {
          const det = await fetchEventDetailOnClick(ev.url);
          const candidateText = [det?.styleText, det?.description].filter(Boolean).join(' ');
          if (candidateText) {
            const cleanVenue = ev.venue && !ev.venue.startsWith('Otros Escenarios') ? ev.venue : '';
            let textForStyle = cleanVenue ? candidateText.split(cleanVenue).join(' ') : candidateText;
            textForStyle = textForStyle.replace(/Consulta nuestra agenda para descubrir los próximos conciertos,?\s*fechas y propuestas de rock,?\s*blues,?\s*soul,?\s*jazz y otros estilos\.?/gi, ' ');
            const fromDesc = extractStyleFromDescription(ev.title, textForStyle);
            if (fromDesc) {
              ev.musicStyle = fromDesc;
              viaAi++;
            }
          }
        } catch {}
      });
    }
  }

  const classified = concerts.filter(e => Boolean(e.musicStyle)).length;
  return { totalConcerts: concerts.length, classified, viaAi };
}

/**
 * Obtiene bajo demanda (al hacer click en un evento) la descripción, el lugar ("Dónde") y el enlace directo
 * del botón "Más info" o "Comprar entradas" sin pasar por vivezaragoza.es en el botón final.
 */
async function fetchEventDetailOnClick(eventUrl) {
  if (!eventUrl || !/^https?:\/\//i.test(eventUrl)) {
    return { description: 'Sin descripción disponible.', actionLabel: 'Ir a Más info', actionUrl: eventUrl || '#', venue: '' };
  }
  if (clickedDetailCache.has(eventUrl)) {
    return clickedDetailCache.get(eventUrl);
  }

  try {
    const html = await fetchHtmlWithTimeout(eventUrl, 7000);
    const $ = cheerio.load(html);

    let infoUrl = null;
    let ticketUrl = null;
    let ldDescription = '';
    let exactVenue = '';
    let exactDate = '';
    let exactTime = '';
    let exactPrice = '';

    // Extraer "Dónde" explícitamente de la ficha
    $('article dt').each((_, dtEl) => {
      if (/d[oó]nde/i.test($(dtEl).text())) {
        const ddText = $(dtEl).next('dd').find('a').first().text().trim() ||
                       $(dtEl).next('dd').clone().children().remove().end().text().trim();
        if (ddText && !isInvalidVenueString(ddText)) {
          exactVenue = ddText;
        }
      }
    });
    if (!exactVenue) {
      const lugarText = $('article a[href*="/hoy/lugar/"]').first().text().trim();
      if (lugarText && !isInvalidVenueString(lugarText)) {
        exactVenue = lugarText;
      }
    }

    $('article a, main a, a.btn, a.button, a.et_pb_button').each((_, aEl) => {
      const txt = $(aEl).text().replace(/\s+/g, ' ').trim();
      const href = $(aEl).attr('href');
      if (!href || !href.startsWith('http')) return;
      if (href.includes('calendar.google.com') || href.includes('vivezaragoza.es')) return;
      if (/facebook\.com\/sharer|twitter\.com\/intent|whatsapp\.com|t\.me\/share/i.test(href)) return;

      if (/m[aá]s\s+info|m[aá]s\s+informaci[oó]n|m[aá]s\s+datos|web\s+oficial|ver\s+en/i.test(txt)) {
        if (!infoUrl) infoUrl = href;
      } else if (/comprar\s+entradas|entradas|tickets/i.test(txt)) {
        if (!ticketUrl) ticketUrl = href;
      }
    });

    $('script[type="application/ld+json"]').each((_, sEl) => {
      try {
        const parsed = JSON.parse($(sEl).html());
        const nodes = parsed['@graph'] ? parsed['@graph'] : (Array.isArray(parsed) ? parsed : [parsed]);
        for (const node of nodes) {
          if (node['@type'] === 'Event') {
            if (node.description && !ldDescription) {
              ldDescription = String(node.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            }
            if (!exactVenue && node.location?.name && !isInvalidVenueString(node.location.name)) {
              exactVenue = node.location.name;
            }
            if (node.startDate) {
              const isoD = String(node.startDate).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
              if (isoD) {
                exactDate = isoD[1];
                exactTime = isoD[2];
              }
            }
            if (node.offers?.price !== undefined) {
              exactPrice = node.offers.price === 0 ? 'Gratis' : `${node.offers.price} €`;
            }
            if (!ticketUrl && node.offers?.url && !String(node.offers.url).includes('vivezaragoza.es')) {
              ticketUrl = node.offers.url;
            }
          }
        }
      } catch (_) {}
    });

    const pText = $('article p, .entry-content p, main p').map((_, p) => $(p).text().trim()).get()
      .filter(t => t.length > 25 && !/propuestas de rock,\s*blues,\s*soul,\s*jazz y otros estilos/i.test(t))
      .join(' ').replace(/\s+/g, ' ').trim();
    const metaDesc = ($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '').trim();
    const rawDesc = (pText || ldDescription || metaDesc || 'Sin descripción disponible.').trim();
    const description = rawDesc.length > 650 ? rawDesc.slice(0, 647) + '...' : rawDesc;

    let actionLabel = 'Ir a Más info';
    let actionUrl = eventUrl;
    if (infoUrl) {
      actionLabel = 'Ir a Más info';
      actionUrl = infoUrl;
    } else if (ticketUrl) {
      actionLabel = 'Comprar entradas';
      actionUrl = ticketUrl;
    }

    const bodyCloneText = $('body').clone().find('script, style, nav, header, footer').remove().end().text().replace(/\s+/g, ' ');
    const estiloMatch = bodyCloneText.match(/\bEstilo\s*:?\s*([A-Za-zÁÉÍÓÚáéíóúñÑ0-9\/\s,&-]{2,45}?)(?=\s*(?:Fecha|Hora|Sala|Lugar|Precio|Ciudad|Entradas|Más info|Compartir|$))/i);
    const styleText = estiloMatch ? estiloMatch[1].trim() : '';

    const result = { description, styleText, actionLabel, actionUrl, venue: exactVenue, date: exactDate, time: exactTime, price: exactPrice };
    clickedDetailCache.set(eventUrl, result);
    return result;
  } catch (_) {
    return { description: 'Sin descripción disponible.', actionLabel: 'Ir a Más info', actionUrl: eventUrl, venue: '', date: '', time: '', price: '' };
  }
}

module.exports = {
  runCalendarUpdate,
  filterEventsByUserProfile,
  fetchEventDetailOnClick,
  scrapeAragonEnVivo,
  scrapeLocoZaragoza,
  scrapeSalaLopez,
  scrapeRockAndBlues,
  scrapeAuditorioZaragoza,
  scrapeEsMadrid,
  scrapeMadridEnVivo,
  scrapeGuiaBarcelona,
  scrapeTeatroYConciertosBarcelona,
  scrapeVisitBerlin,
  scrapeAdiccine,
  scrapeZaragenda,
  scrapeFilmotecaZaragoza,
  scrapePlanetaCierzo,
  scrapeConciertosClub,
  scrapeZgzEnVivo,
  scrapeSongkick,
  scrapeFestivalUrl,
  scrapeGenericUrl,
  resolveVenueTagAndColor,
  resolveStyleTagAndColor,
  resolveFestivalTagAndColor,
  extractConcertVenuesCatalog,
  extractTheaterVenuesCatalog,
  extractExhibitionVenuesCatalog,
  extractConcertStylesCatalog,
  extractConcertFestivalsCatalog,
  assignConcertVenueColorsByVolume,
  isFreeEventPrice,
  parseSpanishDateText,
  formatDateYMD,
  addDays,
  VALID_SHOW_TYPES
};
