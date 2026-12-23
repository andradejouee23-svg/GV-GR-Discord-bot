const {
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} = require('discord.js');
const config = require('../../config');

function displayParts(content) {
  const parts = [];
  let remaining = content;
  while (remaining.length > 4000) {
    let splitAt = remaining.lastIndexOf('\n', 4000);
    if (splitAt < 1) splitAt = 4000;
    parts.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

function separator() {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

function isActionRow(component) {
  return component.data?.type === 1;
}

function addGallery(container, images, headerImageUrl, headerImageAltText) {
  if (!images.length) return null;
  const gallery = new MediaGalleryBuilder();
  for (const url of images) {
    const item = new MediaGalleryItemBuilder().setURL(url);
    if (url === headerImageUrl && headerImageAltText) item.setDescription(headerImageAltText);
    gallery.addItems(item);
  }
  container.addMediaGalleryComponents(gallery);
  return gallery;
}

function embedText(embed, compactText = false) {
  return embedTextParts(embed)
    .map((part) => part.content)
    .filter(Boolean)
    .join(compactText ? '\n' : '\n\n');
}

function embedTextParts(embed) {
  const data = embed.data ?? {};
  return [
    { type: 'author', content: data.author?.name ? `-# ${data.author.name}` : '' },
    { type: 'title', content: data.title ? `## ${data.title}` : '' },
    { type: 'description', content: data.description ?? '' },
    ...(data.fields ?? []).map((field) => ({ type: 'field', content: `**${field.name}**\n${field.value}` })),
    { type: 'footer', content: data.footer?.text ? `-# ${data.footer.text}` : '' },
  ].filter((part) => Boolean(part.content));
}

function convertEmbedPayload(payload, position, data) {
  const embeds = payload.embeds ?? [];
  const color = embeds[0]?.data?.color ?? config.EMBED_COLORS.info;
  const container = new ContainerBuilder().setAccentColor(color);
  const images = [];
  const texts = [];
  const textSegments = [];
  for (const content of displayParts(payload.content ?? '')) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  }
  for (const embed of embeds) {
    const embedData = embed.data ?? {};
    for (const url of [embedData.image?.url, embedData.thumbnail?.url]) {
      if (url && !images.includes(url)) images.push(url);
    }
    if (data.titleDividerEnabled) {
      for (const part of embedTextParts(embed)) {
        const segments = displayParts(part.content);
        segments.forEach((content, index) => textSegments.push({
          content,
          dividerAfter: part.type === 'title' && index === segments.length - 1,
        }));
      }
    } else {
      texts.push(...displayParts(embedText(embed, data.compactText)));
    }
  }
  const headerImageUrl = data.headerImageUrl || '';
  if (headerImageUrl) {
    const existingIndex = images.indexOf(headerImageUrl);
    if (existingIndex !== -1) images.splice(existingIndex, 1);
    if (data.headerImagePosition === 'bottom') images.push(headerImageUrl);
    else images.unshift(headerImageUrl);
  }
  const headerImages = headerImageUrl && data.headerImagePosition !== 'bottom'
    ? images.filter((url) => url === headerImageUrl)
    : [];
  const remainingImages = images.filter((url) => !headerImages.includes(url)
    && !(headerImageUrl && data.headerImagePosition === 'bottom' && url === headerImageUrl));
  const footerImages = headerImageUrl && data.headerImagePosition === 'bottom'
    ? images.filter((url) => url === headerImageUrl)
    : [];
  addGallery(container, headerImages, headerImageUrl, data.headerImageAltText);
  if (headerImages.length && data.imageDividerEnabled) container.addSeparatorComponents(separator());
  addGallery(container, remainingImages, headerImageUrl, data.headerImageAltText);
  if (!headerImageUrl && remainingImages.length && data.imageDividerEnabled) {
    container.addSeparatorComponents(separator());
  }
  for (const text of texts) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  for (const segment of textSegments) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(segment.content));
    if (segment.dividerAfter) container.addSeparatorComponents(separator());
  }
  addGallery(container, footerImages, headerImageUrl, data.headerImageAltText);
  if (footerImages.length && data.imageDividerEnabled) container.addSeparatorComponents(separator());

  const rows = (payload.components ?? []).filter(isActionRow);
  const unsupported = (payload.components ?? []).filter((component) => !isActionRow(component));
  if (position === 'inside' && unsupported.length) {
    throw new Error('This panel contains unsupported controls for inside placement.');
  }
  if (data.buttonDividerEnabled && rows.length) {
    container.addSeparatorComponents(separator());
  }
  if (position === 'inside') {
    for (const row of rows) container.addActionRowComponents(row);
  }
  const payloadWithoutContent = { ...payload };
  delete payloadWithoutContent.content;
  const next = {
    ...payloadWithoutContent,
    flags: (payload.flags ?? 0) | MessageFlags.IsComponentsV2,
    components: position === 'inside' ? [container] : [container, ...rows, ...unsupported],
  };
  delete next.embeds;
  if (next.components.length > 5) {
    throw new Error('This panel has too many controls to place outside its container. Remove some buttons or choose inside placement.');
  }
  return next;
}

function applyPanelButtonPosition(payload, position, data = {}) {
  if (!payload || !Array.isArray(payload.components)) return payload;
  const isV2 = Boolean(payload.flags & MessageFlags.IsComponentsV2);
  if (isV2 && Object.hasOwn(payload, 'embeds')) {
    payload = { ...payload };
    delete payload.embeds;
  }
  const needsV2 = !isV2 && (
    position === 'inside'
    || data.headerImageAltText
    || data.imageDividerEnabled
    || data.buttonDividerEnabled
  );
  if (!isV2 && needsV2) return convertEmbedPayload(payload, position, data);
  if (!isV2 || !payload.components.length) return payload;

  const containers = payload.components.filter((component) => component.data?.type === 17);
  if (!containers.length) return payload;
  const externalRows = payload.components.filter(isActionRow);
  const otherComponents = payload.components.filter((component) => component.data?.type !== 17 && !isActionRow(component));
  const rows = [];
  if (position !== 'auto') {
    for (const container of containers) {
      rows.push(...container.components.filter(isActionRow));
      container.components = container.components.filter((component) => !isActionRow(component));
    }
  }
  const target = containers.at(-1);
  const allRows = [...rows, ...externalRows];
  if (data.titleDividerEnabled) {
    const titleIndex = target.components.findIndex((component) => component.data?.type === 10
      && component.data.content.startsWith('## '));
    if (titleIndex !== -1 && target.components[titleIndex + 1]?.data?.type !== 14) {
      target.components.splice(titleIndex + 1, 0, separator());
    }
  } else {
    const titleIndex = target.components.findIndex((component) => component.data?.type === 10
      && component.data.content.startsWith('## '));
    if (titleIndex !== -1 && target.components[titleIndex + 1]?.data?.type === 14) {
      target.components.splice(titleIndex + 1, 1);
    }
  }
  if (position === 'inside') {
    for (const row of allRows) target.addActionRowComponents(row);
  } else if (position === 'outside') {
    payload.components = [...containers, ...allRows, ...otherComponents];
  }
  const headerImageUrl = data.headerImageUrl || '';
  if (headerImageUrl) {
    for (const container of containers) {
      for (let index = 0; index < container.components.length; index += 1) {
        const component = container.components[index];
        if (component.data?.type !== 12) continue;
        component.data.items = (component.data.items ?? []).filter((item) => item.data?.media?.url !== headerImageUrl);
        if (component.data.items.length) continue;
        if (container.components[index + 1]?.data?.type === 14) container.components.splice(index + 1, 1);
        container.components.splice(index, 1);
        index -= 1;
      }
    }
    const item = new MediaGalleryItemBuilder().setURL(headerImageUrl);
    if (data.headerImageAltText) item.setDescription(data.headerImageAltText);
    const gallery = new MediaGalleryBuilder().addItems(item);
    const firstButtonIndex = target.components.findIndex(isActionRow);
    const imageIndex = data.headerImagePosition === 'bottom' && firstButtonIndex !== -1
      ? firstButtonIndex
      : data.headerImagePosition === 'bottom'
        ? target.components.length
        : 0;
    target.components.splice(imageIndex, 0, gallery);
  }
  if (data.imageDividerEnabled) {
    const imageIndex = target.components.findIndex((component) => component.data?.type === 12
      && (!headerImageUrl || component.data.items?.some((item) => item.data?.media?.url === headerImageUrl)));
    if (imageIndex !== -1 && target.components[imageIndex + 1]?.data?.type !== 14) {
      target.components.splice(imageIndex + 1, 0, separator());
    }
  }
  if (data.buttonDividerEnabled) {
    const buttonIndex = target.components.findIndex(isActionRow);
    const hasButtons = position === 'inside'
      ? buttonIndex !== -1
      : position === 'auto'
        ? buttonIndex !== -1 || externalRows.length > 0
        : allRows.length > 0;
    const insertIndex = buttonIndex !== -1 ? buttonIndex : target.components.length;
    if (hasButtons && target.components[insertIndex - 1]?.data?.type !== 14) {
      target.components.splice(insertIndex, 0, separator());
    }
  }
  if (position === 'inside') payload.components = [...containers, ...otherComponents];
  if (payload.components.length > 5) {
    throw new Error('This panel has too many controls to place outside its container. Remove some buttons or choose inside placement.');
  }
  return payload;
}

module.exports = { applyPanelButtonPosition, convertEmbedPayload };
