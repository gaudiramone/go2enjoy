/**
 * Scrapers específicos de Berlín.
 * Cualquier ajuste para las webs de Berlín se hace aquí sin afectar a otras ciudades.
 */
function createBerlinScrapers(shared) {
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
    runWithConcurrency
  } = shared;

  function parseIsoDateTime(dtStr) {
    const m = String(dtStr || '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
    if (!m) return null;
    const [y, mo, d] = m[1].split('-').map(Number);
    const dateObj = new Date(y, mo - 1, d, 12, 0, 0);
    return Number.isNaN(dateObj.getTime()) ? null : { dateObj, dateStr: m[1], timeStr: m[2] || '' };
  }

  async function scrapeVisitBerlin(targetUrl, city, referenceDate) {
    const events = [];
    const seenUrls = new Set();

    try {
      const refDayStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 0, 0, 0);
      const firstHtml = await fetchHtmlWithTimeout(targetUrl, 15000);
      if (!firstHtml) {
        throw new Error('No se pudo descargar visitberlin.de');
      }

      const $first = cheerio.load(firstHtml);
      const htmlPages = [firstHtml];

      // Paginación Drupal de visitberlin.de (?page=1 .. ?page=9 -> ~300 eventos)
      const hasPageParam = /[?&]page=\d+/i.test(targetUrl);
      if (!hasPageParam && $first('a[href*="page="]').length > 0) {
        const sampleHref = $first('a[href*="page="]').first().attr('href') || '';
        const baseForPages = sampleHref.startsWith('?')
          ? `${targetUrl.split('?')[0]}${sampleHref.replace(/([?&])page=\d+/i, '$1page=__PAGE__')}`
          : `${targetUrl}${targetUrl.includes('?') ? '&' : '?'}page=__PAGE__`;

        const extraUrls = [];
        for (let p = 1; p <= 9; p++) {
          extraUrls.push(new URL(baseForPages.replace('__PAGE__', String(p)), targetUrl).toString());
        }
        const extraHtmls = await runWithConcurrency(
          extraUrls,
          5,
          u => fetchHtmlWithTimeout(u, 15000).catch(() => '')
        );
        htmlPages.push(...extraHtmls);
      }

      for (const html of htmlPages) {
        if (!html) continue;
        const $ = cheerio.load(html);

        $('article.teaser-tile--event').each((_, el) => {
          const $art = $(el);
          const $link = $art.find('a.teaser-tile__link').first();
          const href = $link.attr('href');
          if (!href) return;

          const fullUrl = new URL(href, targetUrl).toString();
          if (seenUrls.has(fullUrl)) return;

          const title = (
            $art.find('.teaser-tile__heading').first().text() ||
            $link.attr('title') ||
            ''
          ).replace(/\s+/g, ' ').trim();
          if (!title || title.length < 2) return;

          const tagText = $art.find('.teaser-tile__topleft-tag').first().text().replace(/\s+/g, ' ').trim();
          if (/^advertisement$/i.test(tagText)) return;

          const descText = $art.find('.teaser-tile__description').first().text().replace(/\s+/g, ' ').trim();
          const durationText = $art.find('.teaser-tile__duration').first().text().replace(/\s+/g, ' ').trim();
          const rawVenue = $art.find('.teaser-tile__location .field__item').first().text().replace(/\s+/g, ' ').trim();

          const startIso = parseIsoDateTime($art.find('.teaser-tile__timespan time[datetime]').first().attr('datetime'));
          const endIso = parseIsoDateTime($art.find('.teaser-tile__duration time[datetime]').first().attr('datetime'));

          let effectiveDate = null;
          let timeStr = '';

          if (startIso) {
            timeStr = startIso.timeStr;
            if (endIso && endIso.dateObj.getTime() >= refDayStart.getTime()) {
              effectiveDate = startIso.dateObj.getTime() < refDayStart.getTime() ? referenceDate : startIso.dateObj;
            } else if (startIso.dateObj.getTime() >= refDayStart.getTime()) {
              effectiveDate = startIso.dateObj;
            } else {
              return;
            }
          } else if (endIso) {
            if (endIso.dateObj.getTime() < refDayStart.getTime()) return;
            effectiveDate = endIso.dateObj;
            timeStr = endIso.timeStr;
          } else if (/permanent/i.test(durationText)) {
            effectiveDate = referenceDate;
          } else {
            effectiveDate = parseSpanishDateText(`${durationText} ${descText}`, href, referenceDate);
            if (!effectiveDate || effectiveDate.getTime() < refDayStart.getTime()) return;
          }

          if (!timeStr) {
            timeStr = extractTimeFromText(`${$art.find('.teaser-tile__timespan').text()} ${durationText}`);
          }

          const urlFallbackType = /\/events\/teatro/i.test(targetUrl)
            ? 'Teatro'
            : (/\/events\/exposiciones|\/exhibitions/i.test(targetUrl)
                ? 'Exposiciones'
                : (/\/events\/cine|\/cinema/i.test(targetUrl) ? 'Cine' : null));

          const combinedText = `${tagText} ${descText} ${durationText}`;
          let showType = classifyShowTypeFromText(title, combinedText, urlFallbackType);
          if (!showType) {
            if (/permanent|permanente|museum|museo|art|arte|history|historia|architecture|arquitectura|science|ciencia|photography|fotograf|gallery|galer/i.test(combinedText)) {
              showType = 'Exposiciones';
            } else if (/stage|theatre|theater|teatro|show|musical|opera|ópera|ballet|cabaret|comedy|comedia|circus|circo/i.test(combinedText)) {
              showType = 'Teatro';
            } else {
              showType = urlFallbackType || 'Conciertos';
            }
          }

          const additionalA = $art.find('.teaser-tile-additional-link a').first();
          const additionalLabel = (additionalA.attr('title') || additionalA.text() || '').trim();
          const actionLabel = /ticket/i.test(additionalLabel) ? 'Comprar entradas' : 'Ir a Más info';
          const vMeta = resolveVenueTagAndColor(rawVenue, city);
          const musicStyle = showType === 'Conciertos' ? extractStyleFromDescription(title, `${tagText} ${descText}`) : '';

          seenUrls.add(fullUrl);
          events.push({
            id: `vber-${Buffer.from(fullUrl).toString('base64').slice(0, 20)}-${formatDateYMD(effectiveDate)}`,
            title,
            artistName: cleanArtistOrGroupName(title),
            musicStyle,
            date: formatDateYMD(effectiveDate),
            time: timeStr,
            venue: vMeta.venueName,
            venueTag: vMeta.venueTag,
            venueColor: vMeta.venueColor,
            url: fullUrl,
            actionLabel,
            section: 'A',
            subType: showType,
            hasOriginalSource: true,
            prioritySource: 2,
            sourceName: getCleanHostname(fullUrl),
            price: /free|gratis|kostenlos/i.test(combinedText) ? 'Gratis' : 'Ver web'
          });
        });
      }

      return { ok: true, targetUrl, count: events.length, events };
    } catch (err) {
      return { ok: false, targetUrl, error: err.message, count: 0, events: [] };
    }
  }

  async function tryScrape(cleanBase, rawUrl, _selectedShowTypes, city, referenceDate) {
    if (cleanBase.includes('visitberlin.de')) {
      const res = await scrapeVisitBerlin(rawUrl, city, referenceDate);
      return { label: 'visitBerlin', res };
    }
    return null;
  }

  return {
    scrapeVisitBerlin,
    tryScrape
  };
}

module.exports = createBerlinScrapers;
