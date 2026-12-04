import Section from 'epubjs/src/section.js';

// Measure one chapter at a time without moving the visible reader. Separate
// Section instances keep search and EPUB.js's location generator free to unload theirs.
export async function measureBookPages(rendition, signal) {
  const { book, manager } = rendition;
  const layout = Object.create(manager.layout);
  const viewSettings = { ...manager.viewSettings, layout, forceEvenPages: false, forceRight: false };
  const host = document.createElement('div');
  host.inert = true;
  host.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;overflow:hidden;width:${viewSettings.width}px;height:${viewSettings.height}px`;
  const ends = [];
  let total = 0;
  document.body.append(host);
  const removeHost = () => host.remove();
  signal.addEventListener('abort', removeHost, { once: true });
  try {
    for (const item of book.spine.spineItems) {
      signal.throwIfAborted();
      let count = 1;
      if (layout.name !== 'pre-paginated') {
        const section = new Section(item, item.hooks);
        const view = new manager.View(section, viewSettings);
        host.append(view.element);
        try {
          await view.display(manager.request);
          signal.throwIfAborted();
          const imagesReady = rendition.adjustImages(view.contents);
          rendition.themes.add('default', view.contents);
          view.contents.textWidth();
          await Promise.all([imagesReady, view.document.fonts.ready]);
          view.setLayout(layout);
          const vertical = view.settings.axis === 'vertical';
          count = Math.max(1, Math.round(vertical ? view.height() / layout.height : view.width() / layout.pageWidth));
        } finally {
          view.destroy();
          view.element.remove();
        }
      }
      total += count;
      ends.push(total);
    }
    return ends;
  } finally {
    signal.removeEventListener('abort', removeHost);
    host.remove();
  }
}
