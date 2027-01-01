/**
 * Scrapers específicos de Zaragoza.
 * Cualquier ajuste para las webs de Zaragoza se hace aquí sin afectar a otras ciudades.
 */
function createZaragozaScrapers(shared) {
  const {
    cheerio,
    SPANISH_MONTHS,
    normalizeText,
    isInvalidVenueString,
    resolveVenueTagAndColor,
    formatDateYMD,
    parseSpanishDateText,
    extractTimeFromText,
    extractStyleFromDescription,
    cleanArtistOrGroupName,
    classifyShowTypeFromText,
    fetchHtmlWithTimeout,
    getCleanHostname,
    runWithConcurrency
  } = shared;

  async function scrapeLocoZaragoza(baseUrl, city, referenceDate) {
    const targetUrl = baseUrl || 'https://www.locozaragozadiscoteca.com/';
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);

      let currentYear = referenceDate.getFullYear();
      const dateStartRegex = /^(lun|mar|mi[eé]|jue|vie|s[aá]b|dom)[a-záéíóú]*\.?\s+(\d{1,2})\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b\s*(.*)$/i;

      const elements = $('h1, h2, h3, h4, a').toArray();
      let pendingEvent = null;

      const flushPending = () => {
        if (!pendingEvent) return;
        const vMeta = resolveVenueTagAndColor('Loco Zaragoza', city);
        const style = extractStyleFromDescription(pendingEvent.title, pendingEvent.title);
        const finalUrl = pendingEvent.url || targetUrl;

        events.push({
          id: `loco-${Buffer.from(pendingEvent.title + pendingEvent.date).toString('base64').slice(0, 20)}-${pendingEvent.date}`,
          title: pendingEvent.title,
          artistName: cleanArtistOrGroupName(pendingEvent.title),
          musicStyle: style,
          date: pendingEvent.date,
          time: pendingEvent.time || '21:00',
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,     // [LOCO ZARAGOZA]
          venueColor: vMeta.venueColor,
          url: finalUrl,
          isTicketUrl: Boolean(pendingEvent.url),
          section: 'A',
          subType: 'Conciertos',
          hasOriginalSource: true,
          prioritySource: 3,            // Prioridad máxima frente a agregadores para evitar duplicados
          sourceName: getCleanHostname(finalUrl),
          price: /entrada\s*libre|gratis/i.test(pendingEvent.title) ? 'Entrada libre' : 'Ver entradas'
        });
        pendingEvent = null;
      };

      for (const el of elements) {
        const tag = (el.tagName || '').toLowerCase();
        const text = $(el).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        if (!text) continue;

        // Detectar cambio de bloque de año (ej: "# 2027")
        if (/^202[6-9]$/.test(text)) {
          flushPending();
          currentYear = parseInt(text, 10);
          continue;
        }

        if (tag === 'h4') {
          const m = text.match(dateStartRegex);
          if (m) {
            flushPending();
            const dayNum = parseInt(m[2], 10);
            const monthName = m[3].toLowerCase();
            const monthIdx = SPANISH_MONTHS[monthName];
            const artistPart = (m[4] || '').trim();

            if (monthIdx !== undefined && artistPart) {
              let yearToUse = currentYear;
              let dt = new Date(yearToUse, monthIdx, dayNum, 12, 0, 0);
              if (dt.getTime() < referenceDate.getTime() - 5 * 86400000 && yearToUse === referenceDate.getFullYear()) {
                yearToUse += 1;
                dt = new Date(yearToUse, monthIdx, dayNum, 12, 0, 0);
              }
              pendingEvent = {
                date: formatDateYMD(dt),
                title: artistPart,
                time: '21:00',
                url: null
              };
            }
          } else if (pendingEvent) {
            // Continuación del nombre del grupo en un h4 siguiente, ej: "(Tributo a Extremoduro)" o "+ LOS FURTIVOS"
            pendingEvent.title = `${pendingEvent.title} ${text}`.replace(/\s+/g, ' ').trim();
          }
        } else if (tag === 'a' && pendingEvent) {
          const href = $(el).attr('href');
          if (href && href.startsWith('http') && /comprar\s+entradas|m[aá]s\s+info|entradas/i.test(text)) {
            pendingEvent.url = href;
            // Extraer hora si viene en la URL de entradas (ej: sessions/12-03-2027-20-00)
            const timeInUrl = href.match(/-(\d{2})-(\d{2})$/);
            if (timeInUrl) {
              pendingEvent.time = `${timeInUrl[1]}:${timeInUrl[2]}`;
            }
            flushPending();
          }
        }
      }
      flushPending();

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  /**
   * Escanea directamente la página oficial de Sala López:
   * https://salalopez.com/eventos/
   * Asigna el TAG [SALA LÓPEZ] y extrae conciertos con su enlace de entradas/info, evitando duplicados con otros agregadores.
   */
  async function scrapeSalaLopez(baseUrl, city, referenceDate) {
    const targetUrl = baseUrl || 'https://salalopez.com/eventos/';
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);
      const vMeta = resolveVenueTagAndColor('Sala López', city);

      $('.dmach-grid-item').each((_, card) => {
        const acfValues = $(card)
          .find('.dmach-acf-value')
          .map((__, el) => $(el).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim())
          .get()
          .filter(Boolean);

        if (acfValues.length === 0) return;

        let title = '';
        let price = 'Ver entradas';
        let dateStr = '';
        let timeStr = '21:00';

        for (const val of acfValues) {
          const dMatch = val.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
          if (dMatch) {
            dateStr = `${dMatch[3]}-${dMatch[2].padStart(2, '0')}-${dMatch[1].padStart(2, '0')}`;
            continue;
          }
          const tMatch = val.match(/HORARIO:\s*(\d{1,2}:\d{2})/i) || val.match(/\b(\d{1,2}:\d{2})\s*HS?\b/i);
          if (tMatch) {
            timeStr = tMatch[1].padStart(5, '0');
            continue;
          }
          if (/anticip|taquilla|€|gratis|libre/i.test(val)) {
            price = val;
            continue;
          }
          if (!title) {
            title = val;
          }
        }

        if (!title || !dateStr) return;

        let ticketUrl = targetUrl;
        $(card).find('a.et_pb_button, a').each((__, aEl) => {
          const txt = $(aEl).text().replace(/\s+/g, ' ').trim();
          const href = $(aEl).attr('href');
          if (!href || !href.startsWith('http')) return;
          if (/autorizacion|menores|\.pdf|\.zip/i.test(txt + ' ' + href)) return;
          if (/comprar\s+entradas|m[aá]s\s+info|m[aá]s\s+datos|entradas/i.test(txt)) {
            ticketUrl = href;
          }
        });

        const style = extractStyleFromDescription(title, title);
        events.push({
          id: `salalopez-${Buffer.from(title + dateStr).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: style,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag, // [SALA LÓPEZ]
          venueColor: vMeta.venueColor,
          url: ticketUrl,
          isTicketUrl: ticketUrl !== targetUrl,
          section: 'A',
          subType: 'Conciertos',
          hasOriginalSource: true,
          prioritySource: 1,
          sourceName: getCleanHostname(ticketUrl),
          price
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  /**
   * Escanea directamente la página oficial de Rock & Blues Café:
   * https://www.rockandbluescafe.com/conciertos/
   * Asigna el TAG [ROCK & BLUES] y extrae todos los conciertos en una sola pasada sin navegación extra.
   */
  async function scrapeRockAndBlues(baseUrl, city, referenceDate) {
    const targetUrl = baseUrl || 'https://www.rockandbluescafe.com/conciertos/';
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);
      const vMeta = resolveVenueTagAndColor('Rock & Blues', city);
      const seenUrls = new Set();

      $('a').each((_, aEl) => {
        const href = $(aEl).attr('href') || '';
        const slugMatch = href.match(/\/conciertos\/.+-(\d{2})-(\d{2})-(\d{4})\/?$/);
        if (!slugMatch) return;

        const fullUrl = new URL(href, targetUrl).toString();
        if (seenUrls.has(fullUrl)) return;
        seenUrls.add(fullUrl);

        const title = $(aEl).find('h3.rb-event-title, h3').first().text().replace(/\s+/g, ' ').trim();
        if (!title) return;

        const cycleText = $(aEl).find('.rb-event-cycle').first().text().replace(/\s+/g, ' ').trim();
        const ribbonText = $(aEl).find('.rb-ribbon').first().text().replace(/\s+/g, ' ').trim();
        const dateText = $(aEl).find('.rb-event-date').first().text().replace(/\s+/g, ' ').trim();

        const dateStr = `${slugMatch[3]}-${slugMatch[2]}-${slugMatch[1]}`;
        const timeStr = extractTimeFromText(dateText || '21:00');
        const style = extractStyleFromDescription(title, `${title} ${cycleText}`);

        events.push({
          id: `rb-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: style,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag, // [ROCK & BLUES]
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: 'Conciertos',
          hasOriginalSource: true,
          prioritySource: 1,
          sourceName: getCleanHostname(fullUrl),
          price: /libre|gratis/i.test(ribbonText) ? 'Acceso libre' : (ribbonText || 'Ver web')
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  /**
   * Escanea directamente la página oficial del Auditorio de Zaragoza:
   * https://auditoriozaragoza.com/
   * Extrae los eventos del calendario con ?occurrence=YYYY-MM-DD en una sola pasada sin navegación extra.
   */
  async function scrapeAuditorioZaragoza(baseUrl, city, referenceDate) {
    const targetUrl = baseUrl || 'https://auditoriozaragoza.com/';
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);
      $('noscript').remove();
      const vMeta = resolveVenueTagAndColor('Auditorio de Zaragoza', city);
      const seenKeys = new Set();

      // 1) Bloques de la página /agenda/ (.qode-news-item + hermano .info-tecnica con h5.fecha-agenda)
      $('.qode-news-item').each((_, itemEl) => {
        const $item = $(itemEl);
        const $col = $item.parent();
        const titleEl = $item.find('h4.qode-post-title a, .entry-title a').first();
        const title = titleEl.text().replace(/\s+/g, ' ').trim();
        const rawHref = titleEl.attr('href') || $col.find('.info-tecnica a[href]').first().attr('href') || '';
        if (!title || title.length < 2 || !rawHref) return;

        const fechaText = $col.find('.info-tecnica .fecha-agenda, .fecha-agenda').first().text().replace(/\s+/g, ' ').trim();
        if (!fechaText) return;
        const parsedDate = parseSpanishDateText(fechaText, rawHref, referenceDate);
        if (!parsedDate) return;
        const dateStr = formatDateYMD(parsedDate);

        const dedupKey = `${normalizeText(title)}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const catText = $item.find('.qode-category-name').first().text().replace(/\s+/g, ' ').trim();
        const timeStr = extractTimeFromText(fechaText);
        const fullUrl = new URL(rawHref, targetUrl).toString();
        const showType = classifyShowTypeFromText(title, `${catText} ${fechaText}`, 'Conciertos') || 'Conciertos';
        const style = showType === 'Conciertos' ? extractStyleFromDescription(title, `${catText} ${fechaText}`) : '';

        events.push({
          id: `aud-${Buffer.from(fullUrl + dateStr).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: style,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag, // [AUDITORIO ZGZ]
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          prioritySource: 1,
          sourceName: getCleanHostname(fullUrl),
          price: 'Ver web'
        });
      });

      // 2) Bloques del calendario clásico con ?occurrence=YYYY-MM-DD
      $('a[href*="occurrence="]').each((_, aEl) => {
        const href = $(aEl).attr('href') || '';
        const occMatch = href.match(/occurrence=(\d{4}-\d{2}-\d{2})/);
        if (!occMatch) return;

        const dateStr = occMatch[1];
        const title = $(aEl).text().replace(/\s+/g, ' ').trim();
        if (!title || title.length < 2) return;

        const fullUrl = new URL(href, targetUrl).toString();
        const dedupKey = `${normalizeText(title)}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const containerText = $(aEl).parent().parent().text().replace(/\s+/g, ' ').trim();
        const timeStr = extractTimeFromText(containerText);
        const showType = classifyShowTypeFromText(title, containerText, 'Conciertos') || 'Conciertos';
        const style = showType === 'Conciertos' ? extractStyleFromDescription(title, containerText) : '';

        events.push({
          id: `aud-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle: style,
          date: dateStr,
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag, // [AUDITORIO ZGZ]
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: showType,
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

  async function scrapeAragonEnVivo(baseUrl, city, referenceDate) {
    const parsedInput = new URL(baseUrl);
    const isVenuePage = /\/sala\/[^/]+/i.test(parsedInput.pathname);
    const isBelushiPage = /\/sala\/belushi/i.test(parsedInput.pathname);
    const eventsUrl = isVenuePage ? baseUrl : new URL('/eventos/', baseUrl).toString();
    const origin = parsedInput.origin;
    const events = [];
    const seenKeys = new Set();

    const decodeEntities = (str) => {
      if (!str) return '';
      return cheerio.load(`<span>${String(str)}</span>`).text().replace(/\s+/g, ' ').trim();
    };

    try {
      let venueQueryParam = '';
      if (isVenuePage) {
        const venueHtml = await fetchHtmlWithTimeout(eventsUrl, 9000).catch(() => '');
        const vidMatch = venueHtml.match(/postid-(\d+)|tribe_venues-(\d+)|"venue_id"\s*:\s*"?(\d+)/i);
        const venueId = vidMatch ? (vidMatch[1] || vidMatch[2] || vidMatch[3]) : '';
        if (venueId) {
          venueQueryParam = `&venue=${venueId}`;
        }
      }

      // 1) Intentar vía API REST de The Events Calendar (todas las páginas, 50 eventos/página)
      let apiWorked = false;
      try {
        const firstRes = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=1${venueQueryParam}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'application/json'
          }
        });
        if (firstRes.ok) {
          const firstJson = await firstRes.json();
          if (Array.isArray(firstJson?.events)) {
            apiWorked = true;
            const totalPages = Math.min(15, Math.max(1, Number(firstJson.total_pages) || 1));
            const allPagesData = [firstJson];
            if (totalPages > 1) {
              const pageNums = [];
              for (let p = 2; p <= totalPages; p++) pageNums.push(p);
              const extraPages = await runWithConcurrency(pageNums, 3, async (pageNum) => {
                try {
                  const r = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=${pageNum}${venueQueryParam}`, {
                    headers: {
                      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                      'Accept': 'application/json'
                    }
                  });
                  return r.ok ? await r.json() : null;
                } catch {
                  return null;
                }
              });
              for (const pj of extraPages) {
                if (pj && Array.isArray(pj.events)) allPagesData.push(pj);
              }
            }

            for (const pageData of allPagesData) {
              for (const item of pageData.events) {
                if (!item?.title || !item?.url) continue;
                const cleanTitle = decodeEntities(item.title);
                if (!cleanTitle) continue;
                const rawDesc = decodeEntities(String(item.description || '').replace(/<[^>]+>/g, ' '));
                const rawVenueName = decodeEntities(item.venue?.venue || '');
                const venueDesc = decodeEntities(String(item.venue?.city || ''));
                const targetCityNorm = normalizeText(city || '');
                const venueCityNorm = normalizeText(venueDesc || '');
                if (targetCityNorm && venueCityNorm && !venueCityNorm.includes(targetCityNorm) && !targetCityNorm.includes(venueCityNorm)) {
                  continue;
                }
                const catNames = Array.isArray(item.categories) ? item.categories.map(c => c?.name || '').join(' ') : '';

                let dateStr = formatDateYMD(referenceDate);
                let timeStr = '20:00';
                const startMatch = String(item.start_date || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
                if (startMatch) {
                  dateStr = startMatch[1];
                  timeStr = startMatch[2];
                }

                const dedupKey = `${normalizeText(cleanTitle)}|${dateStr}`;
                if (seenKeys.has(dedupKey)) continue;
                seenKeys.add(dedupKey);

                const isBelushiEvent = isBelushiPage || /belushi/i.test(rawVenueName);
                const showType = isBelushiEvent
                  ? 'Teatro'
                  : classifyShowTypeFromText(cleanTitle, `${catNames} ${rawDesc} ${rawVenueName} ${venueDesc}`, 'Conciertos');
                const vMeta = resolveVenueTagAndColor(rawVenueName || (isBelushiPage ? 'Belushi' : ''), city);
                const musicStyle = isBelushiEvent
                  ? 'Monólogos'
                  : extractStyleFromDescription(cleanTitle, `${catNames} ${rawDesc} ${venueDesc}`);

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
                  prioritySource: isVenuePage ? 1 : 0,
                  hasOriginalSource: true,
                  sourceName: 'aragonenvivo.com',
                  price: item.cost ? decodeEntities(item.cost) : 'Ver web'
                });
              }
            }
          }
        }
      } catch (_) {}

      // 2) Respaldo HTML clásico (si la API REST no estuviera disponible)
      if (!apiWorked) {
        const html = await fetchHtmlWithTimeout(eventsUrl, 9000);
        const $ = cheerio.load(html);

        $('script[type="application/ld+json"]').each((_, sEl) => {
          try {
            const parsed = JSON.parse($(sEl).html());
            const list = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);

            for (const item of list) {
              if (item['@type'] !== 'Event' || !item.name || !item.url) continue;

              const cleanTitle = item.name.replace(/&#8211;/g, '–').replace(/&#038;/g, '&').trim();
              const rawDesc = (item.description || '')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

              const rawVenueName = (item.location?.name || '').replace(/&#038;/g, '&').trim();
              const venueDesc = (item.location?.description || '').replace(/<[^>]+>/g, ' ');

              let dateStr = formatDateYMD(referenceDate);
              let timeStr = '20:00';
              if (item.startDate) {
                const m = String(item.startDate).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
                if (m) {
                  dateStr = m[1];
                  timeStr = m[2];
                }
              }

              const isBelushiEvent = isBelushiPage || /belushi/i.test(rawVenueName);
              const showType = isBelushiEvent
                ? 'Teatro'
                : classifyShowTypeFromText(cleanTitle, `${rawDesc} ${rawVenueName} ${venueDesc}`, 'Conciertos');
              const vMeta = resolveVenueTagAndColor(rawVenueName || (isBelushiPage ? 'Belushi' : ''), city);
              const musicStyle = isBelushiEvent
                ? 'Monólogos'
                : extractStyleFromDescription(cleanTitle, `${rawDesc} ${venueDesc}`);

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
                prioritySource: isVenuePage ? 1 : 0,
                hasOriginalSource: true,
                sourceName: 'aragonenvivo.com',
                price: item.offers?.price ? String(item.offers.price) : 'Ver web'
              });
            }
          } catch (_) {}
        });
      }

      return { ok: true, targetUrl: eventsUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl: eventsUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeViveZaragozaSection(baseUrl, pathSuffix, fixedShowType, city, referenceDate) {
    const targetUrl = new URL(pathSuffix, baseUrl).toString();
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);

      $('a[href*="/hoy/evento/"]').each((_, el) => {
        const $a = $(el);
        const href = $a.attr('href');
        if (!href) return;
        const fullUrl = new URL(href, baseUrl).toString();

        let title = $a.find('h3, h2, .font-semibold.text-gray-900, .font-bold.text-gray-900').first().text().trim();
        if (!title) {
          title = $a.attr('title') || $a.find('img').attr('alt') || '';
        }
        title = title.replace(/\s+/g, ' ').trim();
        if (!title || title.length < 3) return;

        const allText = $a.text().replace(/\s+/g, ' ').trim();
        const showType = classifyShowTypeFromText(title, allText, fixedShowType);
        if (!showType) return;

        const time = extractTimeFromText(allText);
        const dateObj = parseSpanishDateText(allText, href, referenceDate);

        let venue = '';
        const pTags = $a.find('span.truncate, p');
        pTags.each((__, pEl) => {
          if (venue) return;
          const pTxt = $(pEl).text().replace(/\s+/g, ' ').trim();
          let candidate = pTxt
            .split('★')[0]
            .split('·')[0]
            .replace(/^(Gratis|Consultar\s*precio|Entrada\s*libre|Agotado|Sold\s*out)\s*/i, '')
            .trim();
          if (candidate && candidate !== title && !/\b(hoy|lunes|martes|miércoles|jueves|viernes|sábado|domingo)\b/i.test(candidate) && !isInvalidVenueString(candidate)) {
            venue = candidate;
          }
        });

        const vMeta = resolveVenueTagAndColor(venue, city);
        // Evitar que el nombre de la sala (p.ej. "Rock & Blues") falsee el estilo musical
        const textWithoutVenue = venue ? allText.split(venue).join(' ') : allText;
        const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, textWithoutVenue) : '';

        events.push({
          id: `vz-${Buffer.from(fullUrl).toString('base64').slice(0, 22)}-${formatDateYMD(dateObj)}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: formatDateYMD(dateObj),
          time,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          section: 'A',
          subType: showType,
          prioritySource: 2,
          sourceName: getCleanHostname(baseUrl),
          price: /gratis/i.test(allText) ? 'Gratis' : ((allText.match(/\d+\s*€/) || ['Ver web'])[0])
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeViveZaragoza(baseUrl, selectedShowTypes, city, referenceDate) {
    const cleanBase = (baseUrl || 'https://vivezaragoza.es').replace(/\/$/, '');
    const sectionsToScan = [];
    if (selectedShowTypes.includes('Conciertos')) {
      sectionsToScan.push({ path: '/conciertos', fixedType: 'Conciertos' });
    }
    if (selectedShowTypes.includes('Teatro')) {
      sectionsToScan.push({ path: '/teatro', fixedType: 'Teatro' });
    }
    if (selectedShowTypes.includes('Cine')) {
      sectionsToScan.push({ path: '/cartelera', fixedType: 'Cine' });
    }
    if (selectedShowTypes.includes('Exposiciones')) {
      sectionsToScan.push({ path: '/exposiciones', fixedType: 'Exposiciones' });
    }
    sectionsToScan.push({ path: '/', fixedType: null });

    const results = await Promise.all(
      sectionsToScan.map(sec => scrapeViveZaragozaSection(cleanBase, sec.path, sec.fixedType, city, referenceDate))
    );

    const events = [];
    let okCount = 0;
    for (const r of results) {
      if (r.ok) {
        okCount++;
        events.push(...r.events);
      }
    }
    return {
      ok: okCount > 0,
      targetUrl: `${cleanBase}/`,
      count: events.length,
      events,
      error: okCount === 0 ? 'No se pudo acceder a Vive Zaragoza' : undefined
    };
  }


  async function scrapeFilmotecaZaragoza(targetUrl, city, referenceDate) {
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

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 12000);
      const $ = cheerio.load(html);
      const vMeta = resolveVenueTagAndColor('Filmoteca de Zaragoza', city || 'Zaragoza');

      $('article.elementor-post').each((_, el) => {
        const $a = $(el);
        const titleEl = $a.find('.elementor-post__title a, h2 a, h3 a').first();
        const title = titleEl.text().replace(/\s+/g, ' ').trim();
        const href = titleEl.attr('href') || $a.find('a[href]').first().attr('href') || '';
        if (!title || !href) return;
        const fullUrl = href.startsWith('http') ? href : new URL(href, targetUrl).href;

        const fullText = $a.text().replace(/\s+/g, ' ').trim();
        const dateMatch = fullText.match(/(?:Lunes|Martes|Mi[eé]rcoles|Jueves|Viernes|S[aá]bado|Domingo)?\s*(\d{1,2})\s+(?:de\s+)?([A-Za-zÁÉÍÓÚáéíóúñÑ]+)\s+(\d{4})/i);
        if (!dateMatch) return;

        const day = Number(dateMatch[1]);
        const monKey = norm(dateMatch[2]).replace(/[^a-z]/g, '');
        const month = monthsMap[monKey] || monthsMap[monKey.slice(0, 3)];
        const year = Number(dateMatch[3]);
        if (!day || !month || !year) return;
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

        const timeMatches = [...fullText.matchAll(/(\d{1,2}:\d{2})\s*h?/gi)].map(m => m[1].padStart(5, '0'));
        const times = timeMatches.length > 0 ? [...new Set(timeMatches)] : ['18:00'];

        for (const timeStr of times) {
          const dedupKey = `${fullUrl}|${dateStr}|${timeStr}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);

          events.push({
            id: `filmoteca-${Buffer.from(dedupKey).toString('base64').slice(0, 18)}-${dateStr}`,
            title,
            date: dateStr,
            time: timeStr,
            city: city || 'Zaragoza',
            venue: 'Filmoteca de Zaragoza',
            venueTag: vMeta.venueTag || 'FILMOTECA',
            venueColor: '#f59e0b',
            url: fullUrl,
            actionLabel: 'Ir a Más info',
            section: 'A',
            subType: 'Cine',
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: 'filmotecazaragoza.com',
            price: 'Consultar'
          });
        }
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapePlanetaCierzo(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl).origin;
    const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const cityNorm = norm(city || 'Zaragoza');
    const provParam = cityNorm.includes('huesca') ? '2' : (cityNorm.includes('teruel') ? '3' : '1');

    const urlsToFetch = [...new Set([
      targetUrl,
      `${origin}/agenda?provincia=${provParam}`,
      `${origin}/agenda?provincia=${provParam}&page=2`,
      `${origin}/agenda?provincia=${provParam}&page=3`,
      `${origin}/agenda?provincia=${provParam}&categorias=3` // Cine si aplica o página adicional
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

          const catText = ($c.find('.category-badge, .event-flag, .event-cat-inline').first().text() || '').replace(/\s+/g, ' ').trim();
          const cardText = $c.text().replace(/\s+/g, ' ').trim();
          const lugarMatch = cardText.match(/Lugar:\s*([^·\n]+?)(?:\s*·|\s*Ver\s+\d+|$)/i);
          const rawVenue = (venueFromGcal || (lugarMatch ? lugarMatch[1].trim() : '') || 'Zaragoza').replace(/,\s*Zaragoza$/i, '').trim();

          const showType = classifyShowTypeFromText(title, `${catText} ${rawVenue} ${cardText}`, 'Conciertos') || 'Conciertos';
          const vMeta = resolveVenueTagAndColor(rawVenue, city || 'Zaragoza');
          const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, catText) : '';

          const dedupKey = `${fullUrl}|${dateStr}|${timeStr}`;
          if (seenKeys.has(dedupKey)) return;
          seenKeys.add(dedupKey);

          events.push({
            id: `cierzo-${Buffer.from(dedupKey).toString('base64').slice(0, 18)}-${dateStr}`,
            title,
            date: dateStr,
            time: timeStr,
            city: city || 'Zaragoza',
            venue: vMeta.venueName || rawVenue,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            musicStyle,
            url: fullUrl,
            actionLabel: 'Ir a Más info',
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

  async function scrapeZaragenda(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const origin = new URL(targetUrl).origin;
    const startYMD = formatDateYMD(referenceDate);

    try {
      let page = 1;
      let totalPages = 1;
      while (page <= totalPages && page <= 5) {
        const apiUrl = `${origin}/wp-json/tribe/events/v1/events?per_page=50&page=${page}&start_date=${encodeURIComponent(startYMD)}`;
        const jsonText = await fetchHtmlWithTimeout(apiUrl, 10000);
        const data = JSON.parse(jsonText);
        const list = Array.isArray(data.events) ? data.events : [];
        totalPages = Number(data.total_pages || 1);

        for (const item of list) {
          const title = cheerio.load(`<span>${item.title || ''}</span>`).text().replace(/\s+/g, ' ').trim();
          if (!title || title.length < 2) continue;

          const startRaw = String(item.start_date || '').trim();
          const dateStr = startRaw.slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
          const timeStr = /^\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})/.test(startRaw)
            ? startRaw.match(/^\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})/)[1]
            : '19:30';

          const catsText = (item.categories || []).map(c => c.name || '').join(' ');
          const descText = cheerio.load(`<div>${item.description || ''}</div>`).text().replace(/\s+/g, ' ').trim();
          const rawVenue = cheerio.load(`<span>${item.venue?.venue || ''}</span>`).text().replace(/\s+/g, ' ').trim() || 'Zaragenda';
          const showType = classifyShowTypeFromText(title, `${catsText} ${rawVenue} ${descText}`, 'Conciertos') || 'Conciertos';
          const vMeta = resolveVenueTagAndColor(rawVenue, city);
          const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, `${catsText} ${descText}`) : '';

          const fullUrl = item.url || targetUrl;
          const dedupKey = `${fullUrl}|${dateStr}|${timeStr}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);

          events.push({
            id: `zaragenda-${item.id || Buffer.from(dedupKey).toString('base64').slice(0, 16)}-${dateStr}`,
            title,
            date: dateStr,
            time: timeStr,
            city: city || 'Zaragoza',
            venue: vMeta.venueName || rawVenue,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            musicStyle,
            url: fullUrl,
            actionLabel: 'Ir a Más info',
            section: 'A',
            subType: showType,
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: 'zaragenda.com',
            price: item.cost ? String(item.cost).trim() : 'Ver web'
          });
        }
        page += 1;
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }


  async function scrapeCreedenceSound(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const monthsMap = {
      enero: '01', febrero: '02', marzo: '03', abril: '04', mayo: '05', junio: '06',
      julio: '07', agosto: '08', septiembre: '09', setiembre: '09', octubre: '10', noviembre: '11', diciembre: '12'
    };

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 12000);
      const $ = cheerio.load(html);
      const todayYMD = formatDateYMD(referenceDate || new Date());
      const vMeta = resolveVenueTagAndColor('Sala Creedence', city);

      let collecting = false;
      $('h2').each((_, el) => {
        const title = $(el).text().replace(/\s+/g, ' ').trim();
        if (!title) return;
        if (/pr[oó]ximos conciertos/i.test(title)) {
          collecting = true;
          return;
        }
        if (collecting && /^(club|conciertos anteriores)\s*:?$/i.test(title)) {
          collecting = false;
          return false;
        }
        if (!collecting) return;

        const container = $(el).parent().parent();
        const cardText = container.text().replace(/\s+/g, ' ').trim();
        const rawHref = $(el).find('a').attr('href') ||
          $(el).parent().find('a[href*="/agenda_creedence/"]').first().attr('href') ||
          container.find('a[href*="/agenda_creedence/"]').first().attr('href') || '';
        const fullUrl = rawHref ? new URL(rawHref, targetUrl).toString() : targetUrl;

        let dateStr = '';
        const dm = cardText.match(/\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s+(\d{1,2}),?\s+(\d{4})\b/i);
        if (dm) {
          const mm = monthsMap[dm[1].toLowerCase()];
          const dd = String(dm[2]).padStart(2, '0');
          dateStr = `${dm[3]}-${mm}-${dd}`;
        } else {
          const parsed = parseSpanishDateText(cardText, fullUrl, referenceDate);
          if (parsed && !isNaN(parsed.getTime())) {
            dateStr = formatDateYMD(parsed);
          }
        }
        if (!dateStr || dateStr < todayYMD) return;

        const dedupKey = `${fullUrl}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const timeStr = extractTimeFromText(cardText) || '21:00';
        const musicStyle = extractStyleFromDescription(title, cardText);
        const priceText = /\b(gratis|entrada libre|acceso libre)\b/i.test(cardText) ? 'Gratis' : 'Ver web';

        events.push({
          id: `creedence-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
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
          sourceName: 'creedencesound.com',
          price: priceText,
          isFree: priceText === 'Gratis'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeZaragozaTeatroTribe(targetUrl, defaultVenueName, city, referenceDate) {
    const origin = new URL(targetUrl).origin;
    const hostname = new URL(targetUrl).hostname.replace(/^www\./i, '');
    const events = [];
    const seenKeys = new Set();
    const todayYMD = formatDateYMD(referenceDate || new Date());

    const decodeEntities = (str) => {
      if (!str) return '';
      return cheerio.load(`<span>${String(str)}</span>`).text().replace(/\s+/g, ' ').trim();
    };

    try {
      let apiWorked = false;
      try {
        const firstRes = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=1`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'application/json'
          }
        });
        if (firstRes.ok) {
          const firstJson = await firstRes.json();
          if (Array.isArray(firstJson?.events)) {
            apiWorked = true;
            const totalPages = Math.min(10, Math.max(1, Number(firstJson.total_pages) || 1));
            const allPagesData = [firstJson];
            if (totalPages > 1) {
              const pageNums = [];
              for (let p = 2; p <= totalPages; p++) pageNums.push(p);
              const extraPages = await runWithConcurrency(pageNums, 3, async (pageNum) => {
                try {
                  const r = await fetch(`${origin}/wp-json/tribe/events/v1/events?per_page=50&page=${pageNum}`, {
                    headers: {
                      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                      'Accept': 'application/json'
                    }
                  });
                  return r.ok ? await r.json() : null;
                } catch {
                  return null;
                }
              });
              for (const pj of extraPages) {
                if (pj && Array.isArray(pj.events)) allPagesData.push(pj);
              }
            }

            for (const pageData of allPagesData) {
              for (const item of pageData.events) {
                if (!item?.title || !item?.url) continue;
                const cleanTitle = decodeEntities(item.title);
                if (!cleanTitle) continue;
                let dateStr = '';
                let timeStr = '20:00';
                const startMatch = String(item.start_date || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
                if (startMatch) {
                  dateStr = startMatch[1];
                  timeStr = startMatch[2];
                }
                if (!dateStr || dateStr < todayYMD) continue;

                const dedupKey = `${normalizeText(cleanTitle)}|${dateStr}|${timeStr}`;
                if (seenKeys.has(dedupKey)) continue;
                seenKeys.add(dedupKey);

                const rawVenue = decodeEntities(item.venue?.venue || '') || defaultVenueName;
                const vMeta = resolveVenueTagAndColor(rawVenue, city);
                const resolvedVenue = vMeta.venueTag === 'OTROS ESCENARIOS'
                  ? resolveVenueTagAndColor(defaultVenueName, city)
                  : vMeta;
                const priceText = item.cost ? decodeEntities(item.cost) : 'Ver web';

                events.push({
                  id: `teatro-${Buffer.from(item.url).toString('base64').slice(0, 20)}-${dateStr}`,
                  title: cleanTitle,
                  artistName: cleanArtistOrGroupName(cleanTitle),
                  musicStyle: '',
                  date: dateStr,
                  time: timeStr,
                  venue: resolvedVenue.venueName,
                  venueTag: resolvedVenue.venueTag,
                  venueColor: resolvedVenue.venueColor,
                  url: item.url,
                  actionLabel: 'Ir a Más info',
                  section: 'A',
                  subType: 'Teatro',
                  prioritySource: 1,
                  hasOriginalSource: true,
                  sourceName: hostname,
                  price: priceText,
                  isFree: /\b(gratis|gratuit[oa]|entrada libre|acceso libre)\b/i.test(priceText)
                });
              }
            }
          }
        }
      } catch (_) {}

      if (!apiWorked) {
        const html = await fetchHtmlWithTimeout(targetUrl, 12000);
        const $ = cheerio.load(html);
        const vMeta = resolveVenueTagAndColor(defaultVenueName, city);
        $('script[type="application/ld+json"]').each((_, sEl) => {
          try {
            const parsed = JSON.parse($(sEl).html());
            const list = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
            for (const item of list) {
              if (item['@type'] !== 'Event' || !item.name || !item.url) continue;
              const cleanTitle = decodeEntities(item.name);
              const m = String(item.startDate || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
              if (!m || m[1] < todayYMD) continue;
              const dedupKey = `${normalizeText(cleanTitle)}|${m[1]}|${m[2]}`;
              if (seenKeys.has(dedupKey)) continue;
              seenKeys.add(dedupKey);
              const priceText = item.offers?.price ? String(item.offers.price) : 'Ver web';
              events.push({
                id: `teatro-${Buffer.from(item.url).toString('base64').slice(0, 20)}-${m[1]}`,
                title: cleanTitle,
                artistName: cleanArtistOrGroupName(cleanTitle),
                musicStyle: '',
                date: m[1],
                time: m[2],
                venue: vMeta.venueName,
                venueTag: vMeta.venueTag,
                venueColor: vMeta.venueColor,
                url: item.url,
                actionLabel: 'Ir a Más info',
                section: 'A',
                subType: 'Teatro',
                prioritySource: 1,
                hasOriginalSource: true,
                sourceName: hostname,
                price: priceText,
                isFree: /\b(gratis|gratuit[oa]|entrada libre|acceso libre)\b/i.test(priceText)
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

  async function scrapeZaragozaCultura(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const todayYMD = formatDateYMD(referenceDate || new Date());

    try {
      const apiUrl = `https://www.zaragoza.es/sede/servicio/cultura/evento/list?rf=json&rows=120&q=${encodeURIComponent(`endDate=ge=${todayYMD}T00:00:00Z`)}`;
      const res = await fetch(apiUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'application/json'
        }
      });
      if (!res.ok) {
        return { ok: false, targetUrl, error: `HTTP ${res.status}`, count: 0, events: [] };
      }
      const data = await res.json();
      const rows = Array.isArray(data?.result) ? data.result : [];

      for (const item of rows) {
        const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
        if (!title || !item?.id) continue;

        const sub = Array.isArray(item.subEvent) && item.subEvent[0] ? item.subEvent[0] : {};
        const rawStart = String(sub.startDate || item.startDate || '').trim();
        const rawEnd = String(sub.endDate || item.endDate || rawStart).trim();
        const startMatch = rawStart.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
        const endMatch = rawEnd.match(/^(\d{4}-\d{2}-\d{2})/);
        if (!startMatch) continue;

        let dateStr = startMatch[1];
        const endDateStr = endMatch ? endMatch[1] : dateStr;
        if (endDateStr < todayYMD) continue;
        if (dateStr < todayYMD && endDateStr >= todayYMD) {
          dateStr = todayYMD;
        }
        const timeStr = (startMatch[2] && startMatch[2] !== '00:00') ? startMatch[2] : '19:00';
        const rawVenue = String(sub.location?.title || item.location?.title || '').replace(/\s+/g, ' ').trim();
        const typeText = String(item.type || '').trim();

        let showType = classifyShowTypeFromText(title, `${typeText} ${rawVenue}`, '');
        if (!showType) {
          if (/m[uú]sica|concierto/i.test(typeText)) showType = 'Conciertos';
          else if (/teatro|danza|esc[eé]nic|humor|circo/i.test(typeText)) showType = 'Teatro';
          else if (/cine|proyecci[oó]n|audiovisual/i.test(typeText)) showType = 'Cine';
          else if (/exposici[oó]n|arte|museo/i.test(typeText)) showType = 'Exposiciones';
        }
        if (!showType) continue;

        const dedupKey = `${normalizeText(title)}|${dateStr}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);

        const vMeta = resolveVenueTagAndColor(rawVenue, city);
        const musicStyle = showType === 'Conciertos'
          ? extractStyleFromDescription(title, `${typeText} ${rawVenue}`)
          : '';
        const priceText = item.price ? String(item.price).replace(/\s+/g, ' ').trim() : 'Ver web';
        const itemUrl = `https://www.zaragoza.es/sede/servicio/cultura/evento/${item.id}`;

        events.push({
          id: `zgzcult-${item.id}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: dateStr,
          ...(endDateStr > dateStr ? { rangeEnd: endDateStr } : {}),
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: itemUrl,
          actionLabel: 'Ir a Más info',
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          prioritySource: 0,
          sourceName: 'zaragoza.es',
          price: priceText,
          isFree: /\b(gratis|gratuit[oa]|entrada libre|acceso libre)\b/i.test(priceText)
        });
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeQueHayHoy(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const todayYMD = formatDateYMD(referenceDate || new Date());
    const monthsMap = {
      ene: '01', feb: '02', mar: '03', abr: '04', may: '05', jun: '06',
      jul: '07', ago: '08', sep: '09', oct: '10', nov: '11', dic: '12'
    };

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 12000);
      const $ = cheerio.load(html);

      $('a[href^="/events/"]').each((_, aEl) => {
        const $a = $(aEl);
        const href = String($a.attr('href') || '').trim();
        if (!href) return;
        const fullUrl = new URL(href, targetUrl).toString();
        const title = $a.find('.event-card__title').first().text().replace(/\s+/g, ' ').trim();
        if (!title || title.length < 2) return;

        const $meta = $a.find('.event-card__meta');
        const dateText = $meta.eq(0).text().replace(/\s+/g, ' ').trim();
        const timeAttr = String($meta.eq(0).find('time').attr('datetime') || '').trim();
        const rawVenue = $meta.eq(1).text().replace(/\s+/g, ' ').replace(/,\s*Zaragoza$/i, '').trim();
        const tagsText = $a.find('.event-card__tags .q-chip__content').map((__, c) => $(c).text().trim()).get().join(' ');

        // Parsear fecha o rango "04 nov 2026 - 07 mar 2027" / "01 ene 2027, 19:00"
        const dateMatches = [...dateText.matchAll(/\b(\d{1,2})\s+(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)\s+(\d{4})\b/gi)];
        let dateStr = '';
        let rangeEnd = '';
        if (dateMatches.length >= 1) {
          const m1 = dateMatches[0];
          dateStr = `${m1[3]}-${monthsMap[m1[2].toLowerCase()]}-${String(m1[1]).padStart(2, '0')}`;
          if (dateMatches.length >= 2) {
            const m2 = dateMatches[1];
            rangeEnd = `${m2[3]}-${monthsMap[m2[2].toLowerCase()]}-${String(m2[1]).padStart(2, '0')}`;
          }
        } else if (timeAttr) {
          const isoM = timeAttr.match(/^(\d{4}-\d{2}-\d{2})/);
          if (isoM) dateStr = isoM[1];
        }
        if (!dateStr) return;
        const effectiveEnd = rangeEnd || dateStr;
        if (effectiveEnd < todayYMD) return;
        if (dateStr < todayYMD && effectiveEnd >= todayYMD) dateStr = todayYMD;

        const timeM = dateText.match(/\b(\d{1,2}:\d{2})\b/);
        const timeStr = timeM ? timeM[1].padStart(5, '0') : '19:00';

        const dedupKey = `${fullUrl}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        let showType = classifyShowTypeFromText(title, `${tagsText} ${rawVenue}`, '');
        if (!showType) {
          if (/\barte\b|exposici[oó]n|museo/i.test(tagsText)) showType = 'Exposiciones';
          else if (/teatro|danza|clown|humor|mon[oó]logo/i.test(tagsText)) showType = 'Teatro';
          else if (/cine/i.test(tagsText)) showType = 'Cine';
          else showType = 'Conciertos';
        }

        const vMeta = resolveVenueTagAndColor(rawVenue, city);
        const musicStyle = showType === 'Conciertos'
          ? extractStyleFromDescription(title, `${tagsText} ${rawVenue}`)
          : '';

        events.push({
          id: `qhh-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: dateStr,
          ...(rangeEnd && rangeEnd > dateStr ? { rangeEnd } : {}),
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          actionLabel: 'Ir a Más info',
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          prioritySource: 0,
          sourceName: 'quehayhoy.es',
          price: 'Ver web',
          isFree: false
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeEmfProducciones(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const todayYMD = formatDateYMD(referenceDate || new Date());
    const ref = referenceDate || new Date();

    try {
      const startEpoch = Math.floor(new Date(ref.getFullYear(), ref.getMonth(), 1).getTime() / 1000);
      const endEpoch = Math.floor(new Date(ref.getFullYear(), ref.getMonth() + 4, 1).getTime() / 1000);
      const body = new URLSearchParams({
        action: 'eventon_init_load',
        'global[cal_id]': 'evcal_calendar_321',
        'cals[evcal_calendar_321][sc][focus_start_date_range]': String(startEpoch),
        'cals[evcal_calendar_321][sc][focus_end_date_range]': String(endEpoch)
      });
      const res = await fetch('https://www.emfproducciones.com/wp-admin/admin-ajax.php', {
        method: 'POST',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: body.toString()
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const calHtml = String(json?.cals?.evcal_calendar_321?.html || json?.html || '');
        if (calHtml) {
          const $ = cheerio.load(calHtml);
          $('script[type="application/ld+json"]').each((_, sEl) => {
            try {
              const item = JSON.parse($(sEl).html());
              if (!item || item['@type'] !== 'Event' || !item.name) return;
              const m = String(item.startDate || '').match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
              if (!m || m[1] < todayYMD) return;
              const title = String(item.name).trim();
              const rawVenue = String(item.location?.name || '').trim();
              const dedupKey = `${normalizeText(title)}|${m[1]}`;
              if (seenKeys.has(dedupKey)) return;
              seenKeys.add(dedupKey);
              const vMeta = resolveVenueTagAndColor(rawVenue, city);
              const showType = classifyShowTypeFromText(title, `${rawVenue} ${item.description || ''}`, 'Teatro');
              events.push({
                id: `emf-${Buffer.from(item.url || title).toString('base64').slice(0, 20)}-${m[1]}`,
                title,
                artistName: cleanArtistOrGroupName(title),
                musicStyle: showType === 'Conciertos' ? extractStyleFromDescription(title, item.description || '') : '',
                date: m[1],
                time: m[2] || '20:30',
                venue: vMeta.venueName,
                venueTag: vMeta.venueTag,
                venueColor: vMeta.venueColor,
                url: item.url || targetUrl,
                actionLabel: 'Ir a Más info',
                section: 'A',
                subType: showType || 'Teatro',
                hasOriginalSource: true,
                prioritySource: 0,
                sourceName: 'emfproducciones.com',
                price: 'Ver web',
                isFree: false
              });
            } catch {}
          });
        }
      }
      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeTeatroEsquinas(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();
    const ref = referenceDate || new Date();
    const todayYMD = formatDateYMD(ref);
    const vMeta = resolveVenueTagAndColor('Teatro de las Esquinas', city);
    const origin = new URL(targetUrl).origin;

    try {
      // Si es /es/calendario.html (o calendario), consultar calendar_shortcode.php mes a mes hasta agotar los meses con datos
      if (/calendario/i.test(targetUrl)) {
        let curYear = ref.getFullYear();
        let curMonth = ref.getMonth() + 1;
        let emptyMonthsInARow = 0;

        for (let step = 0; step < 12; step++) {
          const mm = String(curMonth).padStart(2, '0');
          const calUrl = `${origin}/calendar_shortcode.php?itemID=0&y=${curYear}&m=${mm}`;
          const html = await fetchHtmlWithTimeout(calUrl, 12000).catch(() => '');
          if (!html) break;

          const $ = cheerio.load(html);
          let foundInMonth = 0;

          $('.calendar_dies .day:not(.caducat)').each((_, dayEl) => {
            const $day = $(dayEl);
            $day.find('.box_product').each((__, boxEl) => {
              const $box = $(boxEl);
              const boxText = $box.text().replace(/\s+/g, ' ').trim();
              if (!boxText) return;

              const detailUrl = $box.find('[data-open-espectacle]').attr('data-open-espectacle')
                || $box.find('a[href*="/es/programacion/c/"]').first().attr('href')
                || '';
              const buyUrl = $box.find('a[href*="koobin.com"]').first().attr('href') || '';
              const fullUrl = detailUrl ? new URL(detailUrl, origin).toString() : targetUrl;

              // Título desde el enlace de programación o atributo title de imagen
              const titleLink = $box.find('a[href*="/es/programacion/c/"]').filter((___, a) => {
                const t = $(a).text().replace(/\s+/g, ' ').trim();
                return t && !/^comprar$/i.test(t) && !/^programaci[oó]n$/i.test(t);
              }).first();
              const title = (titleLink.text() || $box.find('a.imatge').attr('title') || '').replace(/\s+/g, ' ').trim();
              if (!title || title.length < 2) return;

              // Fecha DD.MM.YY (p.ej. 02.01.27)
              const dm = boxText.match(/\b(\d{2})\.(\d{2})\.(\d{2,4})\b/);
              if (!dm) return;
              const yy = dm[3].length === 2 ? `20${dm[3]}` : dm[3];
              const dateStr = `${yy}-${dm[2]}-${dm[1]}`;
              if (dateStr < todayYMD) return;

              const timeM = boxText.match(/\b(\d{1,2}:\d{2})\s*h?\b/i);
              const timeStr = timeM ? timeM[1].padStart(5, '0') : '20:00';

              const dedupKey = `${normalizeText(title)}|${dateStr}|${timeStr}`;
              if (seenKeys.has(dedupKey)) return;
              seenKeys.add(dedupKey);

              const isMusic = /\bM[ÚU]SICA\b/i.test(boxText) && !/\bFAMILIAR\s+MUSICAL\b/i.test(boxText);
              const showType = isMusic ? 'Conciertos' : 'Teatro';
              const musicStyle = isMusic
                ? extractStyleFromDescription(title, boxText)
                : (/\bHUMOR\b/i.test(boxText) ? 'Monólogos' : '');
              const priceText = /\b(gratis|entrada libre|acceso libre)\b/i.test(boxText) ? 'Gratis' : 'Ver web';
              const actionUrl = buyUrl || fullUrl;

              events.push({
                id: `esquinas-${Buffer.from(fullUrl).toString('base64').slice(0, 18)}-${dateStr}-${timeStr.replace(':', '')}`,
                title,
                artistName: cleanArtistOrGroupName(title),
                musicStyle,
                date: dateStr,
                time: timeStr,
                venue: vMeta.venueName,
                venueTag: vMeta.venueTag,
                venueColor: vMeta.venueColor,
                url: actionUrl,
                actionLabel: buyUrl ? 'Comprar entradas' : 'Ir a Más info',
                isTicketUrl: Boolean(buyUrl),
                section: 'A',
                subType: showType,
                hasOriginalSource: true,
                prioritySource: 1,
                sourceName: 'teatrodelasesquinas.com',
                price: priceText,
                isFree: priceText === 'Gratis'
              });
              foundInMonth++;
            });
          });

          if (foundInMonth === 0) {
            emptyMonthsInARow++;
            if (emptyMonthsInARow >= 2) break;
          } else {
            emptyMonthsInARow = 0;
          }

          curMonth++;
          if (curMonth > 12) {
            curMonth = 1;
            curYear++;
          }
        }

        return { ok: true, targetUrl, count: events.length, events };
      }

      const baseClean = targetUrl.split('?')[0];
      const seenPageUrls = new Set();
      for (let p = 1; p <= 6; p++) {
        const pageUrl = p === 1 ? targetUrl : `${baseClean}?p=${p}`;
        const html = await fetchHtmlWithTimeout(pageUrl, 12000).catch(() => '');
        if (!html) break;
        const $ = cheerio.load(html);

        // Agrupar por URL única de ficha (/es/programacion/c/...)
        const cardByUrl = new Map();
        $('a[href*="/es/programacion/c/"]').each((_, aEl) => {
          const href = String($(aEl).attr('href') || '').trim();
          if (!href) return;
          const fullUrl = new URL(href, pageUrl).toString();
          const txt = $(aEl).text().replace(/\s+/g, ' ').trim();
          const row = $(aEl).closest('.row');
          const rowText = (row.length ? row : $(aEl).parent().parent().parent()).text().replace(/\s+/g, ' ').trim();
          const prev = cardByUrl.get(fullUrl) || { title: '', rowText: '', buyUrl: '' };
          if (txt && txt.length > prev.title.length && !/^comprar$/i.test(txt)) {
            prev.title = txt;
          }
          if (rowText.length > prev.rowText.length) {
            prev.rowText = rowText;
            const buyHref = (row.length ? row : $(aEl).parent().parent().parent()).find('a[href*="koobin.com"]').first().attr('href');
            if (buyHref) prev.buyUrl = buyHref;
          }
          cardByUrl.set(fullUrl, prev);
        });

        let addedOnPage = 0;
        for (const [fullUrl, info] of cardByUrl.entries()) {
          if (seenPageUrls.has(fullUrl)) continue;
          seenPageUrls.add(fullUrl);
          const title = info.title;
          const rowText = info.rowText;
          if (!title || title.length < 2) continue;

          // Fecha formato DD.MM.YY o DD.MM.YYYY (p.ej. 02.01.27)
          const dateMatches = [...rowText.matchAll(/\b(\d{2})\.(\d{2})\.(\d{2,4})\b/g)];
          if (!dateMatches.length) continue;
          const toYMD = (m) => {
            const yy = m[3].length === 2 ? `20${m[3]}` : m[3];
            return `${yy}-${m[2]}-${m[1]}`;
          };
          let dateStr = toYMD(dateMatches[0]);
          const rangeEnd = dateMatches.length >= 2 ? toYMD(dateMatches[1]) : dateStr;
          if (rangeEnd < todayYMD) continue;
          if (dateStr < todayYMD && rangeEnd >= todayYMD) dateStr = todayYMD;

          const dedupKey = `${normalizeText(title)}|${dateStr}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);

          const timeM = rowText.match(/\b(\d{1,2}:\d{2})\s*h?\b/i);
          const timeStr = timeM ? timeM[1].padStart(5, '0') : '20:00';

          const isMusic = /\bM[ÚU]SICA\b/i.test(rowText) && !/\bFAMILIAR\s+MUSICAL\b/i.test(rowText);
          const showType = isMusic ? 'Conciertos' : 'Teatro';
          const musicStyle = isMusic
            ? extractStyleFromDescription(title, rowText)
            : (/\bHUMOR\b/i.test(rowText) ? 'Monólogos' : '');

          const priceText = /\b(gratis|entrada libre|acceso libre)\b/i.test(rowText) ? 'Gratis' : 'Ver web';
          const actionUrl = info.buyUrl || fullUrl;

          events.push({
            id: `esquinas-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle,
            date: dateStr,
            ...(rangeEnd > dateStr ? { rangeEnd } : {}),
            time: timeStr,
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            url: actionUrl,
            actionLabel: info.buyUrl ? 'Comprar entradas' : 'Ir a Más info',
            isTicketUrl: Boolean(info.buyUrl),
            section: 'A',
            subType: showType,
            hasOriginalSource: true,
            prioritySource: 1,
            sourceName: 'teatrodelasesquinas.com',
            price: priceText,
            isFree: priceText === 'Gratis'
          });
          addedOnPage++;
        }

        if (addedOnPage === 0) break;
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function tryScrape(cleanBase, rawUrl, selectedShowTypes, city, referenceDate) {
    if (cleanBase.includes('vivezaragoza.es')) {
      const res = await scrapeViveZaragoza(rawUrl, selectedShowTypes, city, referenceDate);
      return { label: 'Vive Zaragoza', res };
    }
    if (cleanBase.includes('locozaragozadiscoteca.com')) {
      const res = await scrapeLocoZaragoza(rawUrl, city, referenceDate);
      return { label: 'Sala [LOCO ZARAGOZA]', res };
    }
    if (cleanBase.includes('salalopez.com')) {
      const res = await scrapeSalaLopez(rawUrl, city, referenceDate);
      return { label: 'Sala [SALA LÓPEZ]', res };
    }
    if (cleanBase.includes('rockandbluescafe.com')) {
      const res = await scrapeRockAndBlues(rawUrl, city, referenceDate);
      return { label: 'Sala [ROCK & BLUES]', res };
    }
    if (cleanBase.includes('creedencesound.com')) {
      const res = await scrapeCreedenceSound(rawUrl, city, referenceDate);
      return { label: 'Sala [SALA CREEDENCE]', res };
    }
    if (cleanBase.includes('teatrodelmercadozaragoza.com')) {
      const res = await scrapeZaragozaTeatroTribe(rawUrl, 'Teatro del Mercado', city, referenceDate);
      return { label: 'Teatro [T. DEL MERCADO]', res };
    }
    if (cleanBase.includes('teatroprincipalzaragoza.com')) {
      const res = await scrapeZaragozaTeatroTribe(rawUrl, 'Teatro Principal', city, referenceDate);
      return { label: 'Teatro [TEATRO PRINCIPAL]', res };
    }
    if (cleanBase.includes('zaragoza.es')) {
      const res = await scrapeZaragozaCultura(rawUrl, city, referenceDate);
      return { label: 'Zaragoza Cultura', res };
    }
    if (cleanBase.includes('quehayhoy.es')) {
      const res = await scrapeQueHayHoy(rawUrl, city, referenceDate);
      return { label: 'Qué Hay Hoy', res };
    }
    if (cleanBase.includes('emfproducciones.com')) {
      const res = await scrapeEmfProducciones(rawUrl, city, referenceDate);
      return { label: 'EMF Producciones', res };
    }
    if (cleanBase.includes('teatrodelasesquinas.com')) {
      const res = await scrapeTeatroEsquinas(rawUrl, city, referenceDate);
      return { label: 'Teatro [TEATRO ESQUINAS]', res };
    }
    if (cleanBase.includes('auditoriozaragoza.com')) {
      const res = await scrapeAuditorioZaragoza(rawUrl, city, referenceDate);
      return { label: 'Sala [AUDITORIO ZGZ]', res };
    }
    if (cleanBase.includes('aragonenvivo.com')) {
      const res = await scrapeAragonEnVivo(cleanBase, city, referenceDate);
      return { label: 'Aragón en Vivo', res };
    }
    if (cleanBase.includes('zaragenda.com')) {
      const res = await scrapeZaragenda(rawUrl, city, referenceDate);
      return { label: 'Zaragenda', res };
    }
    if (cleanBase.includes('filmotecazaragoza.com')) {
      const res = await scrapeFilmotecaZaragoza(rawUrl, city, referenceDate);
      return { label: 'Filmoteca de Zaragoza', res };
    }
    if (cleanBase.includes('planetacierzo.es')) {
      const res = await scrapePlanetaCierzo(rawUrl, city, referenceDate);
      return { label: 'Planeta Cierzo', res };
    }
    return null;
  }

  return {
    scrapeLocoZaragoza,
    scrapeSalaLopez,
    scrapeRockAndBlues,
    scrapeAuditorioZaragoza,
    scrapeAragonEnVivo,
    scrapeViveZaragozaSection,
    scrapeViveZaragoza,
    scrapeFilmotecaZaragoza,
    scrapePlanetaCierzo,
    scrapeZaragenda,
    scrapeCreedenceSound,
    scrapeZaragozaTeatroTribe,
    scrapeZaragozaCultura,
    scrapeQueHayHoy,
    scrapeEmfProducciones,
    scrapeTeatroEsquinas,
    tryScrape
  };
}

module.exports = createZaragozaScrapers;
