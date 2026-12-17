const {
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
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

function discordHeadingLine(content, defaultLevel = 2) {
  const text = String(content ?? '').trim();
  if (!text) return text;
  if (/^#{1,3}\s/.test(text)) return text;
  return `${'#'.repeat(defaultLevel)} ${text}`;
}

function applyPanelButtonPosition(payload, position, data = {}) {
  if (position === 'auto' || !payload?.components?.length) return payload;
  const isV2 = Boolean(payload.flags & MessageFlags.IsComponentsV2);
  if (isV2) {
    const containers = payload.components.filter((component) => component.data?.type === 17);
    if (!containers.length) return payload;
    const externalRows = payload.components.filter((component) => component.data?.type === 1);
    const otherComponents = payload.components.filter((component) => component.data?.type !== 17 && component.data?.type !== 1);
    const rows = [];
    for (const container of containers) {
      rows.push(...container.components.filter((component) => component.data?.type === 1));
      container.components = container.components.filter((component) => component.data?.type !== 1);
    }
    if (position === 'inside') {
      const target = containers.at(-1);
      for (const row of [...rows, ...externalRows]) target.addActionRowComponents(row);
      payload.components = [...containers, ...otherComponents];
    } else {
      payload.components = [...containers, ...rows, ...externalRows, ...otherComponents];
    }
    if (payload.components.length > 5) throw new Error('This panel has too many controls to place outside its container. Remove some buttons or choose inside placement.');
    return payload;
  }
  if (position !== 'inside') return payload;

  const embeds = payload.embeds ?? [];
  const color = embeds[0]?.data?.color ?? config.EMBED_COLORS.info;
  const container = new ContainerBuilder().setAccentColor(color);
  const images = [];
  const texts = [];
  for (const embed of embeds) {
    const embedData = embed.data ?? {};
    const text = [
      embedData.author?.name ? `-# ${embedData.author.name}` : '',
      embedData.title ? discordHeadingLine(embedData.title) : '',
      embedData.description ?? '',
      ...(embedData.fields ?? []).map((field) => {
        const name = /^#{1,3}\s/.test(String(field.name ?? '').trim())
          ? String(field.name).trim()
          : `**${field.name}**`;
        return `${name}\n${field.value}`;
      }),
      embedData.footer?.text ? `-# ${embedData.footer.text}` : '',
    ].filter(Boolean).join('\n\n');
    texts.push(...displayParts(text));
    if (embedData.image?.url) images.push(embedData.image.url);
    if (embedData.thumbnail?.url) images.push(embedData.thumbnail.url);
  }
  const addImages = (urls) => {
    for (const url of urls) {
      const item = new MediaGalleryItemBuilder().setURL(url);
      if (url === data.headerImageUrl && data.headerImageAltText) item.setDescription(data.headerImageAltText);
      container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(item));
    }
  };
  if (data.headerImagePosition !== 'bottom') addImages(images);
  for (const text of texts) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  if (data.headerImagePosition === 'bottom') addImages(images);
  const rows = payload.components.filter((component) => component.data?.type === 1);
  if (payload.components.length > rows.length) {
    throw new Error('This panel contains unsupported controls for inside placement.');
  }
  for (const row of rows) container.addActionRowComponents(row);
  payload.flags = MessageFlags.IsComponentsV2;
  payload.embeds = [];
  payload.components = [container];
  return payload;
}

module.exports = { applyPanelButtonPosition };
