/**
 * Minimal ambient declarations for the WordPress `wp.*` globals, JSX runtime (`wp.element`),
 * WP Consent API globals, and Hunch's own page globals used by the plugin (ADR 0007).
 */

import type { Hunch } from '../../../src/client/index.ts';
import type { HunchConfig } from '../../../src/elements/config.ts';
import type { HunchEmbedApi, HunchEmbedConfig } from './types.ts';

declare global {
  interface WpElement {
    readonly type: unknown;
    readonly props: Record<string, unknown>;
  }

  type WpNode = WpElement | string | number | boolean | null | undefined | readonly WpNode[];

  type WpComponent<P = object> = (props: P) => WpElement | null;

  interface WpBlockProps {
    className?: string;
    id?: string;
    style?: Record<string, string | number>;
    [key: string]: unknown;
  }

  interface WpBlockAttribute<T> {
    type: 'string' | 'number' | 'boolean' | 'object' | 'array';
    default?: T;
  }

  interface WpBlockEditProps<
    TAttrs extends object = Record<string, unknown>,
    TContext extends object = Record<string, unknown>,
  > {
    attributes: TAttrs;
    setAttributes: (next: Partial<TAttrs>) => void;
    context?: TContext;
  }

  interface WpBlockConfiguration<
    TAttrs extends object = Record<string, unknown>,
    TContext extends object = Record<string, unknown>,
  > {
    apiVersion: number;
    title: string;
    description?: string;
    category: string;
    icon?: string;
    usesContext?: readonly string[];
    attributes?: { [K in keyof TAttrs]?: WpBlockAttribute<TAttrs[K]> };
    edit: WpComponent<WpBlockEditProps<TAttrs, TContext>>;
    save: () => WpElement | null;
  }

  interface WpCoreEditorSelectors {
    isSavingPost(): boolean;
    isAutosavingPost(): boolean;
    didPostSaveRequestSucceed(): boolean;
    getCurrentPostId(): number | string | null;
    getEditedPostAttribute(attribute: 'status'): string | undefined;
    getEditedPostAttribute(attribute: string): unknown;
  }

  type WpNoticeStatus = 'info' | 'success' | 'warning' | 'error';

  interface WpCoreNoticesActions {
    createNotice(
      status: WpNoticeStatus,
      content: string,
      options?: {
        id?: string;
        type?: 'default' | 'snackbar';
        isDismissible?: boolean;
      },
    ): void;
  }

  namespace JSX {
    type Element = WpElement;
    interface ElementChildrenAttribute {
      children: object;
    }
    interface IntrinsicAttributes {
      key?: string | number;
    }
    interface IntrinsicElements {
      div: WpBlockProps & { children?: WpNode };
      p: { className?: string; children?: WpNode };
    }
  }

  namespace wp {
    namespace element {
      function createElement(
        type: unknown,
        props?: Record<string, unknown> | null,
        ...children: WpNode[]
      ): WpElement;
      const Fragment: WpComponent<{ children?: WpNode }>;
    }

    namespace blocks {
      function registerBlockType<
        TAttrs extends object = Record<string, unknown>,
        TContext extends object = Record<string, unknown>,
      >(name: string, settings: WpBlockConfiguration<TAttrs, TContext>): unknown;
    }

    namespace blockEditor {
      const InspectorControls: WpComponent<{ children?: WpNode }>;
      function useBlockProps(extraProps?: Record<string, unknown>): WpBlockProps;
    }

    namespace components {
      const PanelBody: WpComponent<{
        title?: string;
        initialOpen?: boolean;
        children?: WpNode;
      }>;
      const TextControl: WpComponent<{
        label: string;
        help?: string;
        value: string;
        onChange: (value: string) => void;
      }>;
      const SelectControl: WpComponent<{
        label: string;
        value: string;
        options: ReadonlyArray<{ label: string; value: string }>;
        onChange: (value: string) => void;
      }>;
      const RangeControl: WpComponent<{
        label: string;
        value: number | undefined;
        onChange: (value: number | undefined) => void;
        min?: number;
        max?: number;
        allowReset?: boolean;
      }>;
    }

    const serverSideRender: WpComponent<{
      block: string;
      attributes?: object;
      urlQueryArgs?: Record<string, string | number | boolean>;
      EmptyResponsePlaceholder?: WpComponent;
    }>;

    namespace i18n {
      function __(text: string, domain?: string): string;
      function _n(single: string, plural: string, number: number, domain?: string): string;
      function sprintf(format: string, ...args: Array<string | number>): string;
    }

    function apiFetch<T = unknown>(options: {
      path: string;
      method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      data?: unknown;
    }): Promise<T>;

    namespace data {
      function select(store: 'core/editor'): WpCoreEditorSelectors | undefined;
      function dispatch(store: 'core/notices'): WpCoreNoticesActions;
      function subscribe(listener: () => void): () => void;
    }
  }

  interface Window {
    Hunch?: typeof Hunch;
    HunchConfig?: HunchConfig;
    hunchEmbed: HunchEmbedApi;
    hunchEmbedConfig: HunchEmbedConfig;
    wp_has_consent?: (category: string) => boolean;
    wp_set_consent?: (category: string, value: 'allow' | 'deny') => void;
  }

  interface DocumentEventMap {
    'hunch:forgotten': Event;
    wp_listen_for_consent_change: CustomEvent<Record<string, 'allow' | 'deny' | undefined> | null>;
  }
}
