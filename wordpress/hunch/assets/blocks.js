/**
 * The blocks in the editor: server-side rendered previews and a few settings. No build step:
 * plain `wp.*` globals.
 */
(function () {
  'use strict';
  const { registerBlockType } = wp.blocks;
  const { createElement: el, Fragment } = wp.element;
  const { InspectorControls, useBlockProps } = wp.blockEditor;
  const { PanelBody, RangeControl, SelectControl, TextControl, ToggleControl } = wp.components;
  const { __ } = wp.i18n;
  const ServerSideRender = wp.serverSideRender;

  const headingLevels = [2, 3, 4, 5, 6].map((level) => ({
    label: `H${level}`,
    value: String(level),
  }));

  function edit(name, withCount) {
    return function Edit({ attributes, setAttributes, context }) {
      const controls = el(
        InspectorControls,
        null,
        el(
          PanelBody,
          { title: __('Settings', 'hunch') },
          el(TextControl, {
            label: __('Heading', 'hunch'),
            value: attributes.heading || '',
            onChange: (heading) => setAttributes({ heading }),
          }),
          el(SelectControl, {
            label: __('Heading level', 'hunch'),
            value: String(attributes.headingLevel || 2),
            options: headingLevels,
            onChange: (level) => setAttributes({ headingLevel: Number(level) || 2 }),
          }),
          withCount &&
            el(RangeControl, {
              label: __('Number of posts', 'hunch'),
              value: attributes.count || undefined,
              onChange: (count) => setAttributes({ count: count || 0 }),
              min: 1,
              max: 12,
              allowReset: true,
            }),
          el(ToggleControl, {
            label: __('Show featured image', 'hunch'),
            checked: Boolean(attributes.showImage),
            onChange: (showImage) => setAttributes({ showImage }),
          }),
          name === 'hunch/digest' &&
            el(TextControl, {
              label: __('Site context', 'hunch'),
              help: __(
                'Optional description of the site for the browser’s summarizer. Defaults to the site title.',
                'hunch',
              ),
              value: attributes.context || '',
              onChange: (value) => setAttributes({ context: value }),
            }),
        ),
      );
      return el(
        Fragment,
        null,
        name === 'hunch/privacy-controls' ? null : controls,
        el(
          'div',
          useBlockProps(),
          el(ServerSideRender, {
            block: name,
            attributes,
            // The block renderer sets up this post, so related posts preview for it.
            urlQueryArgs: context && context.postId ? { post_id: context.postId } : {},
            EmptyResponsePlaceholder: () =>
              el(
                'p',
                null,
                name === 'hunch/related'
                  ? __('Related posts appear here on published posts.', 'hunch')
                  : __('Shown once the index is built (Settings → Hunch).', 'hunch'),
              ),
          }),
        ),
      );
    };
  }

  const blocks = [
    [
      'hunch/related',
      __('Related posts (Hunch)', 'hunch'),
      __('Posts similar to this one, ranked in the reader’s browser.', 'hunch'),
      true,
    ],
    [
      'hunch/for-you',
      __('For you (Hunch)', 'hunch'),
      __('Recent posts, re-ranked for the reader with their consent, in their browser.', 'hunch'),
      true,
    ],
    [
      'hunch/digest',
      __('Since your last visit (Hunch)', 'hunch'),
      __(
        'Posts published since the reader’s last visit, ranked for them with an optional summary.',
        'hunch',
      ),
      true,
    ],
    [
      'hunch/privacy-controls',
      __('Personalization controls (Hunch)', 'hunch'),
      __('Lets readers turn personalization on, pause it, export or forget it.', 'hunch'),
      false,
    ],
  ];
  for (const [name, title, description, withCount] of blocks) {
    let attributes = {};
    if (name !== 'hunch/privacy-controls') {
      attributes = {
        count: {
          type: 'number',
          default: name === 'hunch/for-you' || name === 'hunch/digest' ? 4 : 0,
        },
        heading: { type: 'string', default: '' },
        headingLevel: { type: 'number', default: 2 },
        showImage: { type: 'boolean', default: false },
      };
      if (name === 'hunch/digest') {
        attributes.context = { type: 'string', default: '' };
      }
    }
    registerBlockType(name, {
      apiVersion: 3,
      title,
      description,
      category: 'widgets',
      icon: 'list-view',
      usesContext: ['postId'],
      attributes,
      edit: edit(name, withCount),
      save: () => null,
    });
  }
})();
