import * as cheerio from 'cheerio';

export interface HtmlObservations {
  title: string | null;
  title_length: number | null;
  meta_description: string | null;
  meta_description_length: number | null;
  viewport: boolean;
  viewport_content: string | null;
  h1_present: boolean;
  h1_count: number;
  h1_text: string | null;
  heading_outline: { level: number; text: string }[];
  heading_hierarchy_ok: boolean;
  images_total: number;
  images_missing_alt: number;
  image_alt_coverage: number | null;
  canonical_url: string | null;
  robots_meta: string | null;
  social: {
    og_title: boolean;
    og_description: boolean;
    og_image: boolean;
    twitter_card: boolean;
    present_count: number;
    total: number;
  };
  mobile: {
    viewport: boolean;
    responsive_images: number;
    media_queries_in_inline_css: number;
    legacy_plugins: boolean;
  };
  nav: {
    nav_elements: number;
    internal_links: number;
    external_links: number;
    has_header: boolean;
    has_footer: boolean;
  };
  contact: {
    emails: string[];
    phones: string[];
    has_contact_link: boolean;
    has_contact_form: boolean;
  };
  ecommerce: {
    signals: string[];
    platforms: string[];
    has_product_schema: boolean;
    has_cart_link: boolean;
    has_checkout_link: boolean;
    has_price_mentions: boolean;
    has_payment_provider: boolean;
  };
  accessibility: {
    lang: string | null;
    forms_total: number;
    forms_unlabeled: number;
    empty_links: number;
    skip_link: boolean;
  };
  design: {
    tables: number;
    legacy_tags: number;
    marquee_tags: number;
    font_tags: number;
    doctype_html5: boolean | null;
  };
}

function cleanText(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function siteHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Deterministic HTML analyzer. Every observation is directly derived from the fetched HTML;
 * nothing here is a performance measurement (those come from PageSpeed Insights separately).
 */
export function analyzeHtml(html: string, pageUrl: URL): HtmlObservations {
  const $ = cheerio.load(html || '');
  const host = siteHost(pageUrl);

  // Meta tags (name= or property=)
  const metaMap = new Map<string, string>();
  $('meta').each((_, element) => {
    const key = (($(element).attr('name') || $(element).attr('property') || '') as string).trim().toLowerCase();
    const content = (($(element).attr('content') || '') as string).trim();
    if (key && content && !metaMap.has(key)) metaMap.set(key, content);
  });

  const rawTitle = cleanText($('title').first().text());
  const title = rawTitle || null;
  const rawMetaDescription = cleanText(metaMap.get('description'));
  const metaDescription = rawMetaDescription || null;

  const viewportContent = metaMap.get('viewport') || null;
  const viewport = Boolean(viewportContent && /width\s*=\s*device-width/i.test(viewportContent));

  // Headings
  const headingTags = $('h1, h2, h3, h4, h5, h6').toArray();
  const headings = headingTags.slice(0, 200).map((element) => ({
    level: Number((element as unknown as { tagName?: string }).tagName?.slice(1) || '1'),
    text: cleanText($(element).text()).slice(0, 140),
  }));
  const h1s = headings.filter((heading) => heading.level === 1);
  let hierarchyOk = headings.length > 0 && headings[0].level === 1;
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i].level > headings[i - 1].level + 1) {
      hierarchyOk = false;
      break;
    }
  }

  // Images & alt coverage
  const images = $('img').toArray();
  let missingAlt = 0;
  for (const image of images) {
    const alt = $(image).attr('alt');
    const ariaHidden = ($(image).attr('aria-hidden') || '').toLowerCase() === 'true';
    const role = ($(image).attr('role') || '').toLowerCase();
    const decorative = ariaHidden || role === 'presentation' || role === 'none';
    if (alt === undefined && !decorative) missingAlt += 1;
  }
  const imagesTotal = images.length;
  const imageAltCoverage = imagesTotal > 0 ? Math.round(((imagesTotal - missingAlt) / imagesTotal) * 100) : null;

  // Canonical / robots
  let canonicalUrl: string | null = null;
  $('link[rel]').each((_, element) => {
    if (canonicalUrl) return;
    const rel = ($(element).attr('rel') || '').toLowerCase().split(/\s+/);
    if (rel.includes('canonical')) {
      const href = ($(element).attr('href') || '').trim();
      if (href) canonicalUrl = href;
    }
  });
  const robotsMeta = metaMap.get('robots') || null;

  // Social metadata
  const social = {
    og_title: Boolean(metaMap.get('og:title')),
    og_description: Boolean(metaMap.get('og:description')),
    og_image: Boolean(metaMap.get('og:image')),
    twitter_card: Boolean(metaMap.get('twitter:card')),
    present_count: 0,
    total: 4,
  };
  social.present_count = [social.og_title, social.og_description, social.og_image, social.twitter_card].filter(Boolean).length;

  // Mobile heuristics
  const responsiveImages = $('img[srcset], img[data-srcset], picture source[srcset]').length;
  let inlineMediaQueries = 0;
  $('style').each((_, element) => {
    const css = $(element).text();
    inlineMediaQueries += (css.match(/@media\b/gi) || []).length;
  });
  const legacyPlugins = $('object, embed, applet').length > 0;

  // Links & navigation
  const anchors = $('a[href]').toArray();
  let internalLinks = 0;
  let externalLinks = 0;
  let hasContactLink = false;
  const emails = new Set<string>();
  const phones = new Set<string>();
  const hrefs: { href: string; text: string }[] = [];

  for (const anchor of anchors.slice(0, 3000)) {
    const element = $(anchor);
    const rawHref = (element.attr('href') || '').trim();
    const linkText = cleanText(element.text()).slice(0, 120);
    if (!rawHref) continue;
    hrefs.push({ href: rawHref, text: linkText });
    const lowerHref = rawHref.toLowerCase();
    const lowerText = linkText.toLowerCase();

    if (/contact|get in touch|reach us|kontakt|contacto|book a call|book a consultation/.test(`${lowerHref} ${lowerText}`)) {
      hasContactLink = true;
    }

    if (lowerHref.startsWith('mailto:')) {
      const address = decodeURIComponent(rawHref.slice(7).split('?')[0]).trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) emails.add(address);
      continue;
    }
    if (lowerHref.startsWith('tel:')) {
      const phone = decodeURIComponent(rawHref.slice(4)).replace(/[^\d+]/g, '');
      if (phone.replace(/\D/g, '').length >= 7) phones.add(phone);
      continue;
    }
    if (lowerHref.startsWith('#') || lowerHref.startsWith('javascript:') || lowerHref.startsWith('data:')) continue;

    try {
      const resolved = new URL(rawHref, pageUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      if (siteHost(resolved) === host) internalLinks += 1;
      else externalLinks += 1;
    } catch {
      // ignore malformed links
    }
  }

  let hasContactForm = false;
  $('form').each((_, form) => {
    if (hasContactForm) return;
    const action = ($(form).attr('action') || '').toLowerCase();
    const controls = $(form).find('input:not([type="hidden"]), textarea, select').length;
    if (controls > 0 && (action.includes('contact') || controls >= 2)) hasContactForm = true;
  });

  // E-commerce signals
  const htmlLower = (html || '').slice(0, 1_500_000).toLowerCase();
  const platforms: string[] = [];
  if (/woocommerce|wc-ajax|wc_add_to_cart|add_to_cart_button|woocommerce-page/.test(htmlLower)) platforms.push('WooCommerce');
  if (/cdn\.shopify\.com|shopify\.theme|shopifyassets|window\.shopify/.test(htmlLower)) platforms.push('Shopify');
  if (/bigcommerce/.test(htmlLower)) platforms.push('BigCommerce');
  if (/magento|mage-init|static\/version\d+\/frontend/.test(htmlLower)) platforms.push('Magento');
  if (/wixstores|wix-ecommerce|wixstore/.test(htmlLower)) platforms.push('Wix Stores');
  if (/squarespace.*commerce|static1\.squarespace\.com.*commerce/.test(htmlLower)) platforms.push('Squarespace Commerce');

  const hasProductSchema =
    /"@type"\s*:\s*"(product|productgroup|offer)"/.test(htmlLower) ||
    /itemtype=["']https?:\/\/schema\.org\/(product|offer)/.test(htmlLower);
  const hasCartLink = hrefs.some(
    ({ href, text }) =>
      /(^|\/)(cart|basket|bag|shopping-cart)(\/|$|\?|\.)/i.test(href) || /^(cart|basket|bag|view cart|shopping cart)\b/i.test(text),
  );
  const hasCheckoutLink = hrefs.some(({ href, text }) => /checkout/i.test(href) || /\bcheckout\b/i.test(text));
  const hasAddToCartControl = /add[\s_-]?to[\s_-]?(cart|bag|basket)|add to cart/.test(htmlLower);
  const hasPriceMentions =
    /(?:[$€£₹]\s?\d[\d,.]*)/.test(htmlLower) || /\b(price list|our prices|pricing|starting at)\b/.test(htmlLower);
  const hasPaymentProvider = /stripe|paypal|razorpay|square(?:up)?|klarna|apple pay|google pay|afterpay/.test(htmlLower);
  const hasProductTerms = /\b(add to cart|product|shop now|our products|collection)\b/.test(htmlLower);

  const signals: string[] = [...platforms];
  if (hasProductSchema) signals.push('Product schema markup');
  if (hasCartLink) signals.push('Shopping cart link');
  if (hasCheckoutLink) signals.push('Checkout link');
  if (hasAddToCartControl) signals.push('Add-to-cart control');
  if (hasPriceMentions) signals.push('Pricing information');
  if (hasPaymentProvider) signals.push('Payment provider integration');
  if (hasProductTerms && (hasCartLink || hasAddToCartControl) && signals.length === 0) signals.push('Product catalog language');

  // Accessibility indicators
  const lang = (($('html').first().attr('lang') || '') as string).trim() || null;
  const labelForIds = new Set<string>();
  $('label[for]').each((_, label) => {
    const target = ($(label).attr('for') || '').trim();
    if (target) labelForIds.add(target);
  });
  const controls = $('input, select, textarea')
    .toArray()
    .filter((element) => {
      const type = (($(element).attr('type') || 'text') as string).toLowerCase();
      return !['hidden', 'submit', 'button', 'reset', 'image'].includes(type);
    });
  let unlabeledControls = 0;
  for (const control of controls) {
    const element = $(control);
    const id = (element.attr('id') || '').trim();
    const hasLabel =
      (id && labelForIds.has(id)) ||
      element.closest('label').length > 0 ||
      Boolean(element.attr('aria-label')?.trim()) ||
      Boolean(element.attr('aria-labelledby')?.trim()) ||
      Boolean(element.attr('title')?.trim());
    if (!hasLabel) unlabeledControls += 1;
  }

  let emptyLinks = 0;
  for (const anchor of anchors.slice(0, 3000)) {
    const element = $(anchor);
    const hasText = cleanText(element.text()).length > 0;
    const hasAria = Boolean(element.attr('aria-label')?.trim()) || Boolean(element.attr('title')?.trim());
    const hasImageAlt = element.find('img[alt]').toArray().some((img) => Boolean(($(img).attr('alt') || '').trim()));
    if (!hasText && !hasAria && !hasImageAlt) emptyLinks += 1;
  }

  let skipLink = false;
  $('a[href^="#"]').each((_, anchor) => {
    if (skipLink) return;
    const text = cleanText($(anchor).text()).toLowerCase();
    if (/\bskip\b|\bjump to\b/.test(text)) skipLink = true;
  });

  // Design heuristics
  const fontTags = $('font').length;
  const marqueeTags = $('marquee').length;
  const legacyTags = $('font, center, blink, marquee, frame, frameset').length;
  const doctypeHtml5 = /^\s*<!doctype\s+html\s*>/i.test(html || '');

  return {
    title,
    title_length: title ? title.length : null,
    meta_description: metaDescription,
    meta_description_length: metaDescription ? metaDescription.length : null,
    viewport,
    viewport_content: viewportContent,
    h1_present: h1s.length > 0,
    h1_count: h1s.length,
    h1_text: h1s[0]?.text || null,
    heading_outline: headings.slice(0, 30),
    heading_hierarchy_ok: hierarchyOk,
    images_total: imagesTotal,
    images_missing_alt: missingAlt,
    image_alt_coverage: imageAltCoverage,
    canonical_url: canonicalUrl,
    robots_meta: robotsMeta,
    social,
    mobile: {
      viewport,
      responsive_images: responsiveImages,
      media_queries_in_inline_css: inlineMediaQueries,
      legacy_plugins: legacyPlugins,
    },
    nav: {
      nav_elements: $('nav').length,
      internal_links: internalLinks,
      external_links: externalLinks,
      has_header: $('header').length > 0,
      has_footer: $('footer').length > 0,
    },
    contact: {
      emails: [...emails].slice(0, 5),
      phones: [...phones].slice(0, 5),
      has_contact_link: hasContactLink,
      has_contact_form: hasContactForm,
    },
    ecommerce: {
      signals,
      platforms,
      has_product_schema: hasProductSchema,
      has_cart_link: hasCartLink,
      has_checkout_link: hasCheckoutLink,
      has_price_mentions: hasPriceMentions,
      has_payment_provider: hasPaymentProvider,
    },
    accessibility: {
      lang,
      forms_total: controls.length,
      forms_unlabeled: unlabeledControls,
      empty_links: emptyLinks,
      skip_link: skipLink,
    },
    design: {
      tables: $('table').length,
      legacy_tags: legacyTags,
      marquee_tags: marqueeTags,
      font_tags: fontTags,
      doctype_html5: doctypeHtml5,
    },
  };
}
