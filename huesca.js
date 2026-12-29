/**
 * Scrapers específicos de Huesca.
 * Cualquier ajuste para las webs de Huesca se hace aquí sin afectar a otras ciudades.
 */
function createHuescaScrapers(shared) {
  const {
    cheerio,
    normalizeText,
    resolveVenueTagAndColor,
    formatDateYMD,
    parseSpanishDateText,
    extractTimeFromText,
    extractStyleFromDescription,
    cleanArtistOrGroupName,
    classifyShowTypeFromText,
    fetchHtmlWithTimeout,
    runWithConcurrency
  } = shared;

  function resolveHuescaVenue(rawVenue, city) {
    const norm = normalizeText(rawVenue || '');
    if (norm.includes('palacio de congresos')) {
      return {
        venueName: 'Palacio de Congresos de Huesca',
        venueTag: 'PALACIO CONGRESOS',
        venueColor: '#0ea5e9'
      };
    }
    if (norm.includes('auditorio') && !norm.includes('zaragoza')) {
      return {
        venueName: 'Auditorio de Huesca',
        venueTag: 'AUDITORIO HUESCA',
        venueColor: '#0ea5e9'
      };
    }
    if (norm.includes('manuel benito moliner') || norm.includes('matadero')) {
      return {
        venueName: 'Centro Cultural Manuel Benito Moliner',
        venueTag: 'C.C. BENITO MOLINER',
        venueColor: '#8b5cf6'
      };
    }
    if (norm.includes('centro civico') || norm.includes('santiago escartin')) {
      return {
        venueName: 'Centro Cívico Santiago Escartín Otín',
        venueTag: 'CENTRO CÍVICO',
        venueColor: '#e11d48'
      };
    }
    if (norm.includes('teatro olimpia')) {
      return {
        venueName: 'Teatro Olimpia',
        venueTag: 'TEATRO OLIMPIA',
        venueColor: '#ef4444'
      };
    }
    if (norm.includes('veintiuno')) {
      return {
        venueName: 'Sala El Veintiuno',
        venueTag: 'EL VEINTIUNO',
        venueColor: '#10b981'
      };
    }
    if (norm.includes('ibercaja')) {
      return {
        venueName: 'Fundación Ibercaja Huesca',
        venueTag: 'IBERCAJA HUESCA',
        venueColor: '#3b82f6'
      };
    }
    return resolveVenueTagAndColor(rawVenue || city, city);
  }

  async function scrapeRadarHuesca(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl || 'https://radarhuesca.es/agenda/').origin;
    const isMainAgenda = /\/agenda\/?$/i.test(new URL(targetUrl || 'https://radarhuesca.es/agenda/').pathname);
    const urlsToFetch = isMainAgenda
      ? [
          `${origin}/agenda/`,
          `${origin}/agenda/musica/`,
          `${origin}/agenda/artes-escenicas/`,
          `${origin}/agenda/cine/`,
          `${origin}/agenda/exposiciones/`
        ]
      : [targetUrl];

    const parseDMY = (txt) => {
      const m = String(txt || '').match(/(\d{1,2})\/(\d{1,2})\/(202\d)/);
      if (!m) return '';
      return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    };

    try {
      const pages = await runWithConcurrency(urlsToFetch, 3, async (u) => {
        try {
          return { url: u, html: await fetchHtmlWithTimeout(u, 9000) };
        } catch {
          return { url: u, html: '' };
        }
      });

      for (const page of pages) {
        if (!page.html) continue;
        const $ = cheerio.load(page.html);
        $('div.tile-home').each((_, tileEl) => {
          const $t = $(tileEl);
          const cancelled = $t.find('.ev-cancelado').text().trim();
          if (/cancelad/i.test(cancelled)) return;

          const titleEl = $t.find('h4.mec-event-title a').first();
          const title = titleEl.text().replace(/\s+/g, ' ').trim();
          const rawHref = titleEl.attr('href') || $t.find('a[href*="/eventos/"]').first().attr('href') || '';
          if (!title || !rawHref) return;

          const startRaw = $t.find('.mec-start-date-label').first().text().trim();
          const endRaw = $t.find('.mec-end-date-label').first().text().trim();
          const startDate = parseDMY(startRaw);
          if (!startDate) return;
          const endDate = parseDMY(endRaw);

          const dedupKey = `${normalizeText(title)}|${startDate}`;
          if (seenKeys.has(dedupKey)) return;
          seenKeys.add(dedupKey);

          const catText = $t.find('.mec-event-detail-tile h6').first().text().replace(/\s+/g, ' ').trim();
          const venueRaw = $t.find('h6.mec-ev-tile-subtitle').first().text().replace(/\s+/g, ' ').trim();
          const fullUrl = rawHref.startsWith('http') ? rawHref : new URL(rawHref, origin).toString();

          let showType = '';
          const catNorm = normalizeText(catText);
          if (catNorm.includes('musica')) showType = 'Conciertos';
          else if (catNorm.includes('artes escenicas') || catNorm.includes('teatro')) showType = 'Teatro';
          else if (catNorm.includes('cine')) showType = 'Cine';
          else if (catNorm.includes('exposicion')) showType = 'Exposiciones';
          else if (page.url.includes('/musica/')) showType = 'Conciertos';
          else if (page.url.includes('/artes-escenicas/')) showType = 'Teatro';
          else if (page.url.includes('/cine/')) showType = 'Cine';
          else if (page.url.includes('/exposiciones/')) showType = 'Exposiciones';
          else showType = classifyShowTypeFromText(title, `${catText} ${venueRaw}`, 'Teatro');

          const vMeta = resolveHuescaVenue(venueRaw, city);
          const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, `${catText} ${venueRaw}`) : '';

          const evObj = {
            id: `rh-${Buffer.from(fullUrl + startDate).toString('base64').slice(0, 20)}-${startDate}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle,
            date: startDate,
            time: '19:30',
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            url: fullUrl,
            section: 'A',
            subType: showType || 'Teatro',
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: 'radarhuesca.es',
            price: 'Ver web'
          };
          if (endDate && endDate >= startDate) {
            evObj.rangeStart = startDate;
            evObj.rangeEnd = endDate;
          }
          events.push(evObj);
        });
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapePlanetaCierzoHuesca(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl).origin;
    const urlsToFetch = [...new Set([
      targetUrl,
      `${origin}/agenda?provincia=2`,
      `${origin}/agenda?provincia=2&page=2`,
      `${origin}/agenda?provincia=2&page=3`,
      `${origin}/agenda?provincia=2&categorias=3`
    ].filter(Boolean))];

    try {
      const htmlList = await runWithConcurrency(urlsToFetch, 3, async (u) => {
        try {
          return { url: u, html: await fetchHtmlWithTimeout(u, 10000) };
        } catch {
          return { url: u, html: '' };
        }
      });

      for (const page of htmlList) {
        if (!page.html) continue;
        const $ = cheerio.load(page.html);
        $('article.event-card').each((_, cardEl) => {
          const $c = $(cardEl);
          const titleLink = $c.find('a[href*="/agenda/"]').filter((__, a) => $(a).text().replace(/\s+/g, ' ').trim().length > 2).first();
          const title = titleLink.text().replace(/\s+/g, ' ').trim();
          const rawHref = titleLink.attr('href') || $c.find('a.event-image-wrapper').attr('href') || '';
          if (!title || !rawHref) return;
          const cleanHref = rawHref.split('?')[0];
          const fullUrl = cleanHref.startsWith('http') ? cleanHref : new URL(cleanHref, origin).href;

          const gcalHref = $c.find('a.event-calendar-icon').attr('href') || '';
          let dateStr = '';
          let timeStr = '19:30';
          let venueFromGcal = '';

          if (gcalHref) {
            try {
              const gUrl = new URL(gcalHref);
              const datesParam = gUrl.searchParams.get('dates') || '';
              const m = datesParam.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
              if (m) {
                dateStr = `${m[1]}-${m[2]}-${m[3]}`;
                timeStr = `${m[4]}:${m[5]}`;
              }
              venueFromGcal = (gUrl.searchParams.get('location') || '').trim();
            } catch {}
          }

          if (!dateStr) {
            const cardText = $c.text().replace(/\s+/g, ' ').trim();
            const parsedDt = parseSpanishDateText(cardText, fullUrl, referenceDate);
            if (parsedDt) dateStr = formatDateYMD(parsedDt);
            const tm = extractTimeFromText(cardText);
            if (tm) timeStr = tm;
          }
          if (!dateStr) return;

          const dedupKey = `${normalizeText(title)}|${dateStr}`;
          if (seenKeys.has(dedupKey)) return;
          seenKeys.add(dedupKey);

          const cardText = $c.text().replace(/\s+/g, ' ').trim();
          const catText = $c.find('.badge, .category, .event-category, [class*="cat"]').text().replace(/\s+/g, ' ').trim();
          const showType = classifyShowTypeFromText(title, `${catText} ${cardText}`, 'Conciertos') || 'Conciertos';
          const rawVenue = venueFromGcal || $c.find('.event-location, .venue, [class*="location"], [class*="place"]').text().replace(/\s+/g, ' ').trim();
          const vMeta = resolveHuescaVenue(rawVenue, city);
          const style = showType === 'Conciertos' ? extractStyleFromDescription(title, `${catText} ${cardText}`) : '';

          events.push({
            id: `pc-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle: style,
            date: dateStr,
            time: timeStr,
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            url: fullUrl,
            section: 'A',
            subType: showType,
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: 'planetacierzo.es',
            price: 'Ver web'
          });
        });
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeElDiarioDeHuesca(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl || 'https://www.eldiariodehuesca.com/agenda.html').origin;

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);

      $('.c-diary-list__txt').each((_, el) => {
        const $box = $(el);
        const titleEl = $box.find('h2.c-diary-list__title a, .c-diary-list__title-lnk').first();
        const title = titleEl.text().replace(/\s+/g, ' ').trim();
        const rawHref = titleEl.attr('href') || '';
        if (!title || !rawHref) return;

        const fullUrl = rawHref.startsWith('http') ? rawHref : new URL(rawHref, origin).toString();
        const subtitle = $box.find('.c-diary-list__subtitle').first().text().replace(/\s+/g, ' ').trim();
        const dateText = $box.find('.m-date--list, .m-date').first().text().replace(/\s+/g, ' ').trim();
        const combinedText = `${dateText} ${subtitle} ${title}`;

        const parsedDt = parseSpanishDateText(combinedText, fullUrl, referenceDate);
        if (!parsedDt) return;
        const dateStr = formatDateYMD(parsedDt);

        const dedupKey = `${normalizeText(title)}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const timeStr = extractTimeFromText(combinedText);
        const showType = classifyShowTypeFromText(title, subtitle, 'Teatro') || 'Teatro';
        const vMeta = resolveHuescaVenue(subtitle, city);
        const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, subtitle) : '';

        events.push({
          id: `edh-${Buffer.from(fullUrl + dateStr).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          sourceName: 'eldiariodehuesca.com',
          price: 'Ver web'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeHuescaEs(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl || 'https://www.huesca.es/la-ciudad/agenda').origin;

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);

      $('.card').each((_, cardEl) => {
        const $c = $(cardEl);
        const linkEl = $c.find('a[href]').first();
        const rawHref = linkEl.attr('href') || '';
        const title = ($c.find('.card-title, h2, h3, h4').first().text() || linkEl.attr('title') || '').replace(/\s+/g, ' ').trim();
        if (!title || !rawHref) return;
        const bodyText = $c.text().replace(/\s+/g, ' ').trim();
        const dmy = bodyText.match(/\b(\d{1,2})\/(\d{1,2})\/(202\d)\b/);
        if (!dmy) return;
        const dateStr = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;

        const dedupKey = `${normalizeText(title)}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const fullUrl = rawHref.startsWith('http') ? rawHref : new URL(rawHref, origin).toString();
        const timeStr = extractTimeFromText(bodyText);
        const showType = classifyShowTypeFromText(title, bodyText, 'Teatro') || 'Teatro';
        const vMeta = resolveHuescaVenue(bodyText, city);

        events.push({
          id: `hes-${Buffer.from(fullUrl + dateStr).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: '',
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          sourceName: 'huesca.es',
          price: 'Ver web'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeAragonEnVivoHuesca(baseUrl, city, referenceDate) {
    const eventsUrl = new URL('/eventos/', baseUrl).toString();
    const origin = new URL(eventsUrl).origin;
    const events = [];
    const seenKeys = new Set();
    const decodeEntities = (str) => (!str ? '' : cheerio.load(`<span>${String(str)}</span>`).text().replace(/\s+/g, ' ').trim());

    try {
      const firstRes = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=1`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'application/json' }
      });
      if (firstRes.ok) {
        const firstJson = await firstRes.json();
        if (Array.isArray(firstJson?.events)) {
          const totalPages = Math.min(15, Math.max(1, Number(firstJson.total_pages) || 1));
          const allPagesData = [firstJson];
          if (totalPages > 1) {
            const pageNums = [];
            for (let p = 2; p <= totalPages; p++) pageNums.push(p);
            const extra = await runWithConcurrency(pageNums, 3, async (p) => {
              try {
                const r = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=${p}`, {
                  headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36', 'Accept': 'application/json' }
                });
                return r.ok ? await r.json() : null;
              } catch { return null; }
            });
            for (const pj of extra) if (pj && Array.isArray(pj.events)) allPagesData.push(pj);
          }

          for (const pageData of allPagesData) {
            for (const item of pageData.events) {
              if (!item?.title || !item?.url) continue;
              const venueCity = normalizeText(decodeEntities(item.venue?.city || ''));
              if (!venueCity.includes('huesca')) continue;
              const cleanTitle = decodeEntities(item.title);
              const rawDesc = decodeEntities(String(item.description || '').replace(/<[^>]+>/g, ' '));
              const rawVenueName = decodeEntities(item.venue?.venue || '');
              const catNames = Array.isArray(item.categories) ? item.categories.map(c => c?.name || '').join(' ') : '';
              const m = String(item.start_date || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
              const dateStr = m ? m[1] : formatDateYMD(referenceDate);
              const timeStr = m ? m[2] : '20:00';
              const dedupKey = `${normalizeText(cleanTitle)}|${dateStr}`;
              if (seenKeys.has(dedupKey)) continue;
              seenKeys.add(dedupKey);
              const showType = classifyShowTypeFromText(cleanTitle, `${catNames} ${rawDesc} ${rawVenueName}`, 'Conciertos');
              const vMeta = resolveHuescaVenue(rawVenueName, city);
              const musicStyle = extractStyleFromDescription(cleanTitle, `${catNames} ${rawDesc}`);
              events.push({
                id: `aev-${Buffer.from(item.url).toString('base64').slice(0, 22)}-${dateStr}`,
                title: cleanTitle,
                artistName: cleanArtistOrGroupName(cleanTitle),
                musicStyle,
                date: dateStr,
                time: timeStr,
                venue: vMeta.venueName,
                venueTag: vMeta.venueTag,
                venueColor: vMeta.venueColor,
                url: item.url,
                section: 'A',
                subType: showType || 'Conciertos',
                hasOriginalSource: true,
                sourceName: 'aragonenvivo.com',
                price: item.cost ? decodeEntities(item.cost) : 'Ver web'
              });
            }
          }
        }
      }
      return { ok: true, targetUrl: eventsUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl: eventsUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function tryScrape(cleanBase, rawUrl, selectedShowTypes, city, referenceDate) {
    if (cleanBase.includes('radarhuesca.es')) {
      const res = await scrapeRadarHuesca(rawUrl, city, referenceDate);
      return { label: 'Radar Huesca', res };
    }
    if (cleanBase.includes('planetacierzo.es')) {
      const res = await scrapePlanetaCierzoHuesca(rawUrl, city, referenceDate);
      return { label: 'Planeta Cierzo', res };
    }
    if (cleanBase.includes('eldiariodehuesca.com')) {
      const res = await scrapeElDiarioDeHuesca(rawUrl, city, referenceDate);
      return { label: 'El Diario de Huesca', res };
    }
    if (cleanBase.includes('huesca.es')) {
      const res = await scrapeHuescaEs(rawUrl, city, referenceDate);
      return { label: 'huesca.es', res };
    }
    if (cleanBase.includes('aragonenvivo.com')) {
      const res = await scrapeAragonEnVivoHuesca(rawUrl, city, referenceDate);
      return { label: 'Aragón en Vivo', res };
    }
    return null;
  }

  return {
    scrapeRadarHuesca,
    scrapePlanetaCierzoHuesca,
    scrapeElDiarioDeHuesca,
    scrapeHuescaEs,
    tryScrape
  };
}

module.exports = createHuescaScrapers;
