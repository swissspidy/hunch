/**
 * The blocks in the editor: server-side rendered previews and a few settings. Metadata lives in
 * `wordpress/hunch/blocks/<slug>/block.json` and is registered on the server; `@wordpress/*`
 * imports and the JSX runtime are externalized to WordPress's globals at build time (ADR 0007).
 */

import { InspectorControls, useBlockProps } from '@wordpress/block-editor';
import { registerBlockType, type BlockEditProps } from '@wordpress/blocks';
import {
  PanelBody,
  RangeControl,
  SelectControl,
  TextControl,
  ToggleControl,
} from '@wordpress/components';
import { __ } from '@wordpress/i18n';
import { ServerSideRender } from '@wordpress/server-side-render';
import digestBlock from '../blocks/digest/block.json';
import forYouBlock from '../blocks/for-you/block.json';
import privacyControlsBlock from '../blocks/privacy-controls/block.json';
import relatedBlock from '../blocks/related/block.json';

type BlockName = 'hunch/related' | 'hunch/for-you' | 'hunch/digest' | 'hunch/privacy-controls';

type BlockAttributes = {
  count?: number;
  heading?: string;
  headingLevel?: number;
  showImage?: boolean;
  showBecause?: boolean;
  showHide?: boolean;
  context?: string;
};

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
              <ToggleControl
                label={__('Show featured image', 'hunch')}
                checked={Boolean(attributes.showImage)}
                onChange={(showImage) => setAttributes({ showImage })}
              />
              {name === 'hunch/for-you' && (
                <ToggleControl
                  label={__('Show “Because you read” line', 'hunch')}
                  checked={attributes.showBecause ?? true}
                  onChange={(showBecause) => setAttributes({ showBecause })}
                />
              )}
              {name === 'hunch/for-you' && (
                <ToggleControl
                  label={__('Show hide button', 'hunch')}
                  checked={attributes.showHide ?? true}
                  onChange={(showHide) => setAttributes({ showHide })}
                />
              )}
              {name === 'hunch/digest' && (
                <TextControl
                  label={__('Site context', 'hunch')}
                  help={__(
                    'Optional description of the site for the browser’s summarizer. Defaults to the site title.',
                    'hunch',
                  )}
                  value={attributes.context || ''}
                  onChange={(value) => setAttributes({ context: value })}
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

// Metadata (apiVersion, title, description, attributes, context, icon, category) comes from each
// block's block.json, registered on the server in Hunch_Front::register() so translations apply.
registerBlockType<BlockAttributes>(relatedBlock.name, {
  edit: edit('hunch/related', true),
  save: () => null,
});
registerBlockType<BlockAttributes>(forYouBlock.name, {
  edit: edit('hunch/for-you', true),
  save: () => null,
});
registerBlockType<BlockAttributes>(digestBlock.name, {
  edit: edit('hunch/digest', true),
  save: () => null,
});
registerBlockType<BlockAttributes>(privacyControlsBlock.name, {
  edit: edit('hunch/privacy-controls', false),
  save: () => null,
});
