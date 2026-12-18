/**
 * The blocks in the editor: server-side rendered previews and a few settings. `@wordpress/*`
 * imports and the JSX runtime are externalized to WordPress's globals at build time (ADR 0007).
 */

import { InspectorControls, useBlockProps } from '@wordpress/block-editor';
import { registerBlockType, type BlockEditProps } from '@wordpress/blocks';
import { PanelBody, RangeControl, SelectControl, TextControl } from '@wordpress/components';
import { __ } from '@wordpress/i18n';
import { ServerSideRender } from '@wordpress/server-side-render';

type BlockName = 'hunch/related' | 'hunch/for-you' | 'hunch/privacy-controls';

type BlockAttributes = {
  count?: number;
  heading?: string;
  headingLevel?: number;
};

interface BlockDefinition {
  name: BlockName;
  title: string;
  description: string;
  withCount: boolean;
}

const headingLevels = [2, 3, 4, 5, 6].map((level) => ({
  label: `H${level}`,
  value: String(level),
}));

function edit(name: BlockName, withCount: boolean) {
  return function Edit({ attributes, setAttributes, context }: BlockEditProps<BlockAttributes>) {
    const blockProps = useBlockProps();
    const postId = typeof context.postId === 'number' ? context.postId : undefined;
    return (
      <>
        {name !== 'hunch/privacy-controls' && (
          <InspectorControls>
            <PanelBody title={__('Settings', 'hunch')}>
              <TextControl
                label={__('Heading', 'hunch')}
                value={attributes.heading || ''}
                onChange={(heading) => setAttributes({ heading })}
              />
              <SelectControl
                label={__('Heading level', 'hunch')}
                value={String(attributes.headingLevel || 2)}
                options={headingLevels}
                onChange={(level) => setAttributes({ headingLevel: Number(level) || 2 })}
              />
              {withCount && (
                <RangeControl
                  label={__('Number of posts', 'hunch')}
                  value={attributes.count || undefined}
                  onChange={(count) => setAttributes({ count: count || 0 })}
                  min={1}
                  max={12}
                  allowReset
                />
              )}
            </PanelBody>
          </InspectorControls>
        )}
        <div {...blockProps}>
          <ServerSideRender
            block={name}
            attributes={attributes}
            // The block renderer sets up this post, so related posts preview for it.
            urlQueryArgs={postId ? { post_id: postId } : {}}
            EmptyResponsePlaceholder={() => (
              <p>
                {name === 'hunch/related'
                  ? __('Related posts appear here on published posts.', 'hunch')
                  : __('Shown once the index is built (Settings → Hunch).', 'hunch')}
              </p>
            )}
          />
        </div>
      </>
    );
  };
}

const blocks: readonly BlockDefinition[] = [
  {
    name: 'hunch/related',
    title: __('Related posts (Hunch)', 'hunch'),
    description: __('Posts similar to this one, ranked in the reader’s browser.', 'hunch'),
    withCount: true,
  },
  {
    name: 'hunch/for-you',
    title: __('For you (Hunch)', 'hunch'),
    description: __(
      'Recent posts, re-ranked for the reader with their consent, in their browser.',
      'hunch',
    ),
    withCount: true,
  },
  {
    name: 'hunch/privacy-controls',
    title: __('Personalization controls (Hunch)', 'hunch'),
    description: __(
      'Lets readers turn personalization on, pause it, export or forget it.',
      'hunch',
    ),
    withCount: false,
  },
];

for (const { name, title, description, withCount } of blocks) {
  registerBlockType<BlockAttributes>(name, {
    apiVersion: 3,
    title,
    description,
    category: 'widgets',
    icon: 'list-view',
    usesContext: ['postId'],
    attributes:
      name === 'hunch/privacy-controls'
        ? {}
        : {
            count: { type: 'number', default: name === 'hunch/for-you' ? 4 : 0 },
            heading: { type: 'string', default: '' },
            headingLevel: { type: 'number', default: 2 },
          },
    edit: edit(name, withCount),
    save: () => null,
  });
}
