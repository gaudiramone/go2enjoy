/**
 * Scrapers específicos de Madrid.
 * Cualquier ajuste para las webs de Madrid se hace aquí sin afectar a otras ciudades.
 */
function createMadridScrapers(shared) {
  const {
    cheerio,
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
  } = shared;

  async function scrapeEsMadrid(targetUrl, city, referenceDate) {
    const events = [];

    try {
      const html = await fetchHtmlWithTimeout(targetUrl, 9000);
      const $ = cheerio.load(html);
      $('noscript').remove();
      const seenUrls = new Set();

      const fixedByUrl = /agenda-teatro|agenda-musicales|teatro-y-danza|musicales/i.test(targetUrl)
        ? 'Teatro'
        : (/agenda-musica|\/musica\b/i.test(targetUrl)
            ? 'Conciertos'
            : (/agenda-exposiciones|\/exposiciones\b/i.test(targetUrl) ? 'Exposiciones' : null));

      const baseOrigin = 'https://www.madridcitytourism.com';
      const legacyNodes = $('.node-event');
      const cardList = legacyNodes.length > 0
        ? legacyNodes.toArray()
        : $('a[href*="/agenda/"]').toArray().map(a => $(a).parent()[0]);

      cardList.forEach((el) => {
        const $node = $(el);
        const rawText = $node.text().replace(/\s+/g, ' ').trim();
        if (!rawText || /^finalizado\b/i.test(rawText)) return;

        const href = $node.find('a[href*="/agenda/"]').first().attr('href') || $node.find('a').first().attr('href');
        if (!href) return;
        const fullUrl = new URL(href, legacyNodes.length > 0 ? targetUrl : baseOrigin).toString();
        if (seenUrls.has(fullUrl)) return;
        seenUrls.add(fullUrl);

        const title = (
          $node.find('h2, h3, h4, .field-name-title a').first().text().trim() ||
          $node.find('img').attr('alt') ||
          $node.find('a').filter((__, a) => $(a).text().trim().length > 2).first().text().trim()
        ).replace(/\s+/g, ' ').trim();
        if (!title || title.length < 3) return;

        const descText = $node.find('.rich-text, p').first().text().replace(/\s+/g, ' ').trim() || rawText;

        // Extraer lugar y fecha de paréntesis tipo "(Movistar Arena. 4 dic)." o texto tipo "Museo Thyssen. Hasta 24 ene"
        let rawVenue = '';
        let dateContext = descText;
        const parenMatch = descText.match(/\(([^()]+)\)\.?\s*$/);
        if (parenMatch) {
          const inside = parenMatch[1].trim();
          const dotIdx = inside.indexOf('.');
          if (dotIdx > 0) {
            rawVenue = inside.slice(0, dotIdx).trim();
            dateContext = inside.slice(dotIdx + 1).trim();
          } else {
            dateContext = inside;
          }
        } else {
          const splitDateMatch = descText.match(/^(.+?)\.\s*((?:Hasta|Desde|Del?)\b.+|\d{1,2}\s+(?:de\s+)?[a-záéíóúñ]+.*)$/i);
          if (splitDateMatch) {
            rawVenue = splitDateMatch[1].trim();
            dateContext = splitDateMatch[2].trim();
          }
        }

        const dateObj = parseSpanishDateText(dateContext, href, referenceDate);
        const refDayStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);
        const effectiveDate = dateObj.getTime() < refDayStart.getTime() ? referenceDate : dateObj;
        const timeStr = extractTimeFromText(rawText);
        const vMeta = resolveVenueTagAndColor(rawVenue, city);
        const showType = fixedByUrl || classifyShowTypeFromText(title, rawText, 'Conciertos') || 'Conciertos';
        const cleanVenue = rawVenue || '';
        const textForStyle = cleanVenue ? rawText.split(cleanVenue).join(' ') : rawText;
        const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, textForStyle) : '';

        events.push({
          id: `esm-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${formatDateYMD(effectiveDate)}`,
          title,
          artistName: cleanArtistOrGroupName(title),
          musicStyle,
          date: formatDateYMD(effectiveDate),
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
          price: /gratis|gratuito|entrada libre/i.test(rawText) ? 'Gratis' : 'Ver web'
        });
      });

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }


  async function scrapeMadridEnVivo(targetUrl, city, referenceDate) {
    const events = [];
    const seenKeys = new Set();

    const pagesToFetch = [{ url: targetUrl, explicitDate: null }];
    const isRootOrAgenda = /madridenvivo\.com\/(agenda-de-conciertos-y-espectaculo\/?)?$/i.test(targetUrl);
    if (isRootOrAgenda) {
      // Consultar los próximos 14 días de agenda diaria (?fecha=DD-MM-YYYY) en paralelo
      for (let offset = 0; offset < 14; offset++) {
        const dt = addDays(referenceDate, offset);
        const dd = String(dt.getDate()).padStart(2, '0');
        const mm = String(dt.getMonth() + 1).padStart(2, '0');
        const yyyy = dt.getFullYear();
        pagesToFetch.push({
          url: `https://madridenvivo.com/agenda-de-conciertos-y-espectaculo/?fecha=${dd}-${mm}-${yyyy}`,
          explicitDate: formatDateYMD(dt)
        });
      }
    }

    let lastErr = '';
    try {
      const htmlList = await runWithConcurrency(pagesToFetch, 3, async (p) => {
        try {
          return { ...p, html: await fetchHtmlWithTimeout(p.url, 15000) };
        } catch (err) {
          lastErr = err?.message || 'Timeout/Error';
          return { ...p, html: '' };
        }
      });

      for (const page of htmlList) {
        if (!page.html) continue;
        const $ = cheerio.load(page.html);
        $('noscript').remove();

        // 1. Tarjetas de listado completo (.item-evento) en /agenda-de-conciertos-y-espectaculo/?fecha=DD-MM-YYYY
        $('.item-evento').each((_, cardEl) => {
          const $c = $(cardEl);
          const href = $c.find('a[href*="/evento/"]').first().attr('href') || '';
          if (!href) return;
          const fullUrl = new URL(href, page.url).toString();

          const title = (
            $c.find('.item-evento__nombre__enlace').first().text() ||
            $c.find('.item-evento__nombre').first().text() ||
            ''
          ).replace(/\s+/g, ' ').trim();
          if (!title || title.length < 2) return;

          const genreText = ($c.find('.item-evento__generos__enlace, .item-evento__generos').first().text() || '').replace(/\s+/g, ' ').trim();
          const rawVenue = (
            $c.find('.item-evento__sala__enlace').first().text() ||
            $c.find('.item-evento__sala').first().text() ||
            ''
          ).replace(/\s+/g, ' ').trim();
          const timeRaw = ($c.find('.item-evento__pases').first().text() || '').replace(/\s+/g, ' ').trim();
          const priceRaw = ($c.find('.item-evento__anticipada__texto').first().text() || '').replace(/\s+/g, ' ').trim();

          const dateStr = page.explicitDate || formatDateYMD(parseSpanishDateText(title, href, referenceDate));
          const dedupKey = `${fullUrl}|${dateStr}`;
          if (seenKeys.has(dedupKey)) return;
          seenKeys.add(dedupKey);

          const timeStr = extractTimeFromText(timeRaw);
          const vMeta = resolveVenueTagAndColor(rawVenue, city);
          const showType = classifyShowTypeFromText(title, `${genreText} ${rawVenue}`, 'Conciertos') || 'Conciertos';
          const musicStyle = showType === 'Conciertos'
            ? (extractStyleFromDescription(title, genreText) || mapExternalGenreToStyleLabel(genreText))
            : '';

          events.push({
            id: `mev-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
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
            prioritySource: 1,
            sourceName: getCleanHostname(fullUrl),
            price: priceRaw || 'Ver web'
          });
        });

        // 2. Tarjetas destacadas en portada (a[href*="/evento/"] con .destacados-titulo)
        if (!page.explicitDate) {
          $('a[href*="/evento/"]').each((_, aEl) => {
            const $a = $(aEl);
            const href = $a.attr('href') || '';
            if (!href) return;
            const fullUrl = new URL(href, page.url).toString();

            const title = ($a.find('.destacados-titulo, h2, h3').first().text() || '').replace(/\s+/g, ' ').trim();
            if (!title || title.length < 2) return;

            const dateText = ($a.find('.destacados-fecha').first().text() || $a.text()).replace(/\s+/g, ' ').trim();
            const dateObj = parseSpanishDateText(dateText, href, referenceDate);
            const dateStr = formatDateYMD(dateObj);

            const dedupKey = `${fullUrl}|${dateStr}`;
            if (seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            const rawVenue = ($a.find('.sala_destacado').first().text() || '').replace(/\s+/g, ' ').trim();
            const timeRaw = ($a.find('.destacados-sala-hora').first().text() || $a.text()).replace(/\s+/g, ' ').trim();
            const timeStr = extractTimeFromText(timeRaw);

            const vMeta = resolveVenueTagAndColor(rawVenue, city);
            const showType = classifyShowTypeFromText(title, `${rawVenue} ${timeRaw}`, 'Conciertos') || 'Conciertos';
            const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, title) : '';

            events.push({
              id: `mev-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${dateStr}`,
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
              prioritySource: 1,
              sourceName: getCleanHostname(fullUrl),
              price: 'Ver web'
            });
          });
        }
      }

      if (events.length === 0 && htmlList.every(p => !p.html) && lastErr) {
        return { ok: false, targetUrl, error: lastErr, count: 0, events: [] };
      }
      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }


  async function tryScrape(cleanBase, rawUrl, _selectedShowTypes, city, referenceDate) {
    if (cleanBase.includes('esmadrid.com') || cleanBase.includes('madridcitytourism.com')) {
      const res = await scrapeEsMadrid(rawUrl, city, referenceDate);
      return { label: 'esMADRID', res };
    }
    if (cleanBase.includes('madridenvivo.com')) {
      const res = await scrapeMadridEnVivo(rawUrl, city, referenceDate);
      return { label: 'Madrid en Vivo', res };
    }
    return null;
  }

  return {
    scrapeEsMadrid,
    scrapeMadridEnVivo,
    tryScrape
  };
}

module.exports = createMadridScrapers;
