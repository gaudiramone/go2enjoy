/**
 * Scrapers específicos de Barcelona.
 * Cualquier ajuste para las webs de Barcelona se hace aquí sin afectar a otras ciudades.
 */
function createBarcelonaScrapers(shared) {
  const {
    cheerio,
    resolveVenueTagAndColor,
    formatDateYMD,
    parseSpanishDateText,
    extractTimeFromText,
    extractStyleFromDescription,
    cleanArtistOrGroupName,
    classifyShowTypeFromText,
    fetchHtmlWithTimeout,
    getCleanHostname,
    mapExternalGenreToStyleLabel
  } = shared;

  function parseDdMmYyyy(str) {
    const m = String(str || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!m) return null;
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  async function scrapeGuiaBarcelona(targetUrl, city, referenceDate) {
    const events = [];
    const seenUrls = new Set();

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 25000);
      const $ = cheerio.load(html);
      const refDayStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);

      // En guia.barcelona.cat/es cada tarjeta tiene un enlace /detall/ de título y otro opcional en "Dónde:"
      $('a[href*="/detall/"]').each((_, a) => {
        const $a = $(a);
        const href = $a.attr('href');
        if (!href) return;

        const card = $a.closest('article, li, .card, .item, .col, div').parent();
        const cardText = card.text().replace(/\s+/g, ' ').trim();
        if (!cardText.includes('Cuándo:') && !cardText.includes('Dónde:')) return;

        // Solo procesar el primer enlace /detall/ de la tarjeta (el del evento, no el del recinto)
        const firstDetallHref = card.find('a[href*="/detall/"]').first().attr('href');
        if (firstDetallHref !== href) return;

        const fullUrl = new URL(href, targetUrl).toString();
        if (seenUrls.has(fullUrl)) return;

        const title = $a.text().replace(/\s+/g, ' ').trim();
        if (!title || title.length < 3) return;

        // Extraer Dónde y Cuándo
        const dondeMatch = cardText.match(/D[óo]nde:\s*(.+?)(?=Cu[áa]ndo:|$)/i);
        const cuandoMatch = cardText.match(/Cu[áa]ndo:\s*(.+)$/i);
        const rawVenue = dondeMatch ? dondeMatch[1].trim() : '';
        const cuandoText = cuandoMatch ? cuandoMatch[1].trim() : '';

        // Parsear rango "De DD/MM/YYYY a DD/MM/YYYY" o fecha única "DD/MM/YYYY"
        const allDates = [...cuandoText.matchAll(/(\d{1,2}\/\d{1,2}\/\d{4})/g)].map(m => parseDdMmYyyy(m[1])).filter(Boolean);
        let dateObj = null;
        if (allDates.length >= 2) {
          const [startD, endD] = allDates;
          if (endD.getTime() < refDayStart.getTime()) return;
          dateObj = startD.getTime() < refDayStart.getTime() ? referenceDate : startD;
        } else if (allDates.length === 1) {
          dateObj = allDates[0];
          if (dateObj.getTime() < refDayStart.getTime()) return;
        } else {
          dateObj = parseSpanishDateText(cuandoText || cardText, href, referenceDate);
        }

        const timeStr = extractTimeFromText(cuandoText || cardText);
        const vMeta = resolveVenueTagAndColor(rawVenue, city);
        const showType = classifyShowTypeFromText(title, cardText, 'Conciertos') || 'Conciertos';
        const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, cardText) : '';

        seenUrls.add(fullUrl);
        events.push({
          id: `gbcn-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${formatDateYMD(dateObj)}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: formatDateYMD(dateObj),
          time: timeStr,
          venue: vMeta.venueName,
          venueTag: vMeta.venueTag,
          venueColor: vMeta.venueColor,
          url: fullUrl,
          actionLabel: 'Ir a Más info',
          section: 'A',
          subType: showType,
          hasOriginalSource: true,
          prioritySource: 2,
          sourceName: getCleanHostname(fullUrl),
          price: /gratis|gratuito|entrada libre|gratu[ïi]t/i.test(cardText) ? 'Gratis' : 'Ver web'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function scrapeTeatroYConciertosBarcelona(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();

    try {
      const isRoot = /^https?:\/\/(?:www\.)?teatroyconciertosbarcelona\.com\/?$/i.test(targetUrl);
      const fetchUrl = isRoot ? 'https://teatroyconciertosbarcelona.com/agenda' : targetUrl;
      const html = await fetchHtmlWithTimeout(fetchUrl, 15000);
      const $ = cheerio.load(html);
      const refDayStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);

      $('a.event-card-link[href*="/agenda/"], a[href*="/agenda/"]').each((_, a) => {
        const $a = $(a);
        const href = $a.attr('href');
        if (!href) return;

        const title = ($a.find('.event-body h3, h3, h2').first().text() || $a.find('img').attr('alt') || '').replace(/\s+/g, ' ').trim();
        if (!title || title.length < 2) return;

        const dayText = $a.find('.event-date .d').first().text().trim();
        const monthText = $a.find('.event-date .m').first().text().trim();
        const metaText = $a.find('.event-meta').first().text().replace(/\s+/g, ' ').trim();
        const venueRaw = $a.find('.event-venue').first().text().replace(/\s*·\s*Barcelona\s*$/i, '').replace(/\s+/g, ' ').trim();
        const genreBadges = $a.find('.badge-genre').map((__, b) => $(b).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean);
        const genreText = genreBadges.join(' ');

        const dateInput = dayText && monthText ? `${dayText} ${monthText}` : metaText;
        const dateObj = parseSpanishDateText(dateInput, href, referenceDate);
        if (!dateObj || dateObj.getTime() < refDayStart.getTime()) return;

        const dateStr = formatDateYMD(dateObj);
        const fullUrl = new URL(href, fetchUrl).toString();
        const dedupKey = `${fullUrl}|${dateStr}`;
        if (seenKeys.has(dedupKey)) return;
        seenKeys.add(dedupKey);

        const timeStr = extractTimeFromText(metaText);
        const vMeta = resolveVenueTagAndColor(venueRaw, city);

        let showType = 'Conciertos';
        if (/teatro|comedia|mon[óo]logo|danza|musical|circo|magia|infantil/i.test(`${genreText} ${title}`)) {
          showType = 'Teatro';
        } else if (/cine|pel[íi]cula|proyecci[óo]n/i.test(`${genreText} ${title}`)) {
          showType = 'Cine';
        } else if (/exposición|exposicion|museo|galer[íi]a/i.test(`${genreText} ${title}`)) {
          showType = 'Exposiciones';
        } else {
          showType = classifyShowTypeFromText(title, `${genreText} ${metaText} ${venueRaw}`, 'Conciertos') || 'Conciertos';
        }

        let musicStyle = '';
        if (showType === 'Conciertos') {
          musicStyle = mapExternalGenreToStyleLabel(genreText) || extractStyleFromDescription(title, `${genreText} ${metaText}`);
        }

        events.push({
          id: `tcb-${Buffer.from(dedupKey).toString('base64').slice(0, 20)}`,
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
          subType: showType,
          hasOriginalSource: true,
          prioritySource: 2,
          sourceName: getCleanHostname(fullUrl),
          price: /gratis|gratuito|entrada libre/i.test(`${genreText} ${metaText}`) ? 'Gratis' : 'Ver web'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function tryScrape(cleanBase, rawUrl, _selectedShowTypes, city, referenceDate) {
    if (cleanBase.includes('guia.barcelona.cat')) {
      const res = await scrapeGuiaBarcelona(rawUrl, city, referenceDate);
      return { label: 'Guía Barcelona', res };
    }
    if (cleanBase.includes('teatroyconciertosbarcelona.com')) {
      const res = await scrapeTeatroYConciertosBarcelona(rawUrl, city, referenceDate);
      return { label: 'Teatro y Conciertos BCN', res };
    }
    return null;
  }

  return {
    scrapeGuiaBarcelona,
    scrapeTeatroYConciertosBarcelona,
    tryScrape
  };
}

module.exports = createBarcelonaScrapers;
