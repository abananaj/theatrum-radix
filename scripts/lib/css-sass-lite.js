/* eslint-env es6 */
'use strict';

/*
 * Sass-lite transforms for Lightning CSS.
 *
 * Adds four build-time at-rules on top of Lightning CSS via its `customAtRules`
 * + Visitor API (no text preprocessing):
 *
 *   "at-rule" mixin <name> { style-block }  - define a reusable block
 *   "at-rule" include <name>;               - splice a mixin body at this point
 *   "at-rule" placeholder <name> { decls }  - define a group target for extend
 *   "at-rule" extend %<name> | <name>;      - true selector-grouping extend
 *
 * Parameters are passed as CSS custom properties: the caller sets `--x` on the
 * rule and the mixin body reads `var(--x, fallback)`.
 *
 * Compilation is two passes over the bundled AST:
 *   Pass A (createCollectVisitor) - gather mixin / placeholder bodies and the
 *                                   selectors that extend each target.
 *   Pass B (createApplyVisitor)   - expand includes, synthesise one grouped rule
 *                                   per extended placeholder.
 *
 * `bundleAsyncWithSassLite(options)` is a drop-in replacement for
 * `lightningcss.bundleAsync` that runs both passes.
 *
 * Extending a real class selector is intentionally unsupported (it throws) -
 * define a placeholder instead.
 */

/**
 * External dependencies
 */
import { bundleAsync } from 'lightningcss';

/**
 * customAtRules descriptor passed to Lightning CSS.
 *
 * `@extend` uses the raw token-list prelude (`*`) because `<custom-ident>` and
 * `<string>` both throw on the leading `%` token.
 *
 * @type {Object}
 */
export const SASS_LITE_AT_RULES = {
	mixin: { prelude: '<custom-ident>', body: 'style-block' },
	include: { prelude: '<custom-ident>' },
	placeholder: { prelude: '<custom-ident>', body: 'style-block' },
	extend: { prelude: '*' },
};

const SASS_LITE_TOKEN_RE = /@(?:mixin|include|placeholder|extend)\b/;

/**
 * Cheap check for whether a stylesheet uses any sass-lite at-rule.
 *
 * @param {string} css - CSS source.
 * @return {boolean} True when at least one sass-lite at-rule is present.
 */
export function needsSassLite( css ) {
	return typeof css === 'string' && SASS_LITE_TOKEN_RE.test( css );
}

/**
 * Deep clone a selector component list.
 *
 * @param {*} value - A selector component list.
 * @return {*} A deep copy.
 */
const cloneSelector = ( value ) =>
	typeof structuredClone === 'function'
		? structuredClone( value )
		: JSON.parse( JSON.stringify( value ) );

/**
 * Normalise a captured AST fragment in place so Lightning CSS can deserialize it
 * back when it is re-injected at a different point in the tree.
 *
 * Lightning CSS 1.33 serialises `var()` / `env()` value nodes with `from: null`
 * (the CSS-modules specifier slot) and `fallback: null` when there is no
 * fallback, but its own deserializer rejects both forms ("expected an
 * object-like struct named Specifier" / "expected a sequence"). Dropping the
 * two keys reproduces exactly what a fresh parse of the same value looks like.
 *
 * @param {*} node - Any AST node/array captured from a visitor.
 * @return {*} The same node, mutated.
 */
function scrubForReinjection( node ) {
	if ( Array.isArray( node ) ) {
		node.forEach( scrubForReinjection );
		return node;
	}
	if ( node && typeof node === 'object' ) {
		if ( 'from' in node && node.from === null ) {
			delete node.from;
		}
		if (
			( node.type === 'var' || node.type === 'env' ) &&
			node.value &&
			typeof node.value === 'object' &&
			( node.value.fallback === null ||
				node.value.fallback === undefined )
		) {
			delete node.value.fallback;
		}
		for ( const key of Object.keys( node ) ) {
			scrubForReinjection( node[ key ] );
		}
	}
	return node;
}

/**
 * Scrub then deep-copy a list of AST nodes so the returned value is both
 * deserializable and free of shared references with the registry.
 *
 * @param {Array} nodes - AST nodes to hand back to Lightning CSS.
 * @return {Array} A safe, independent copy.
 */
function finalizeNodes( nodes ) {
	return JSON.parse( JSON.stringify( scrubForReinjection( nodes ) ) );
}

/**
 * Parse an `@extend` prelude token list into a target descriptor.
 *
 * Accepts `%name`, bare `name` (both → placeholder) and `.name` (→ class).
 *
 * @param {Object} prelude - The `rule.prelude` object (`{ value: token[] }`).
 * @return {{kind: 'placeholder'|'class', name: string}} Target descriptor.
 * @throws {Error} When the prelude is anything more complex than a single target.
 */
export function parseExtendPrelude( prelude ) {
	const tokens = (
		prelude && Array.isArray( prelude.value ) ? prelude.value : []
	)
		.map( ( t ) => ( t && t.type === 'token' ? t.value : t ) )
		.filter(
			( t ) => t && t.type !== 'white-space' && t.type !== 'whitespace'
		);

	if ( tokens.length === 1 && tokens[ 0 ].type === 'ident' ) {
		return { kind: 'placeholder', name: tokens[ 0 ].value };
	}
	if (
		tokens.length === 2 &&
		tokens[ 0 ].type === 'delim' &&
		tokens[ 0 ].value === '%' &&
		tokens[ 1 ].type === 'ident'
	) {
		return { kind: 'placeholder', name: tokens[ 1 ].value };
	}
	if (
		tokens.length === 2 &&
		tokens[ 0 ].type === 'delim' &&
		tokens[ 0 ].value === '.' &&
		tokens[ 1 ].type === 'ident'
	) {
		return { kind: 'class', name: tokens[ 1 ].value };
	}

	throw new Error(
		'@extend supports only "%placeholder", "placeholder" or ".single-class" ' +
			'targets (compound/descendant selectors and comma lists are not supported).'
	);
}

/**
 * Registry key for an `@extend` target descriptor.
 *
 * @param {{kind: string, name: string}} target - From {@link parseExtendPrelude}.
 * @return {string} `%name` for placeholders, `.name` for classes.
 */
export function extendKey( target ) {
	return target.kind === 'placeholder'
		? `%${ target.name }`
		: `.${ target.name }`;
}

/**
 * Recursively expand a `@mixin` body, resolving nested `@include` and guarding
 * against cycles.
 *
 * @param {string}             name   - Mixin name to expand.
 * @param {Map<string, Array>} mixins - Collected mixin bodies.
 * @param {string[]}           stack  - Expansion stack (internal).
 * @return {Array} Flat list of AST nodes to splice at the call site.
 * @throws {Error} On a cycle or an undefined mixin.
 */
export function expandMixin( name, mixins, stack = [] ) {
	if ( stack.includes( name ) ) {
		throw new Error(
			`@mixin cycle detected: ${ [ ...stack, name ].join( ' → ' ) }`
		);
	}
	if ( ! mixins.has( name ) ) {
		throw new Error(
			`@include references undefined @mixin "${ name }". Defined: ${
				[ ...mixins.keys() ].join( ', ' ) || '(none)'
			}`
		);
	}

	const out = [];
	for ( const node of mixins.get( name ) ) {
		if (
			node &&
			node.type === 'custom' &&
			node.value &&
			node.value.name === 'include'
		) {
			const inner = node.value.prelude && node.value.prelude.value;
			out.push( ...expandMixin( inner, mixins, [ ...stack, name ] ) );
		} else {
			out.push( node );
		}
	}
	return out;
}

/**
 * Remove duplicate selector entries (compared structurally).
 *
 * @param {Array<Array>} selectors - Lightning CSS selector component lists.
 * @return {Array<Array>} Deduplicated list (order preserved).
 */
function dedupeSelectors( selectors ) {
	const seen = new Set();
	const out = [];
	for ( const selector of selectors ) {
		const key = JSON.stringify( selector );
		if ( ! seen.has( key ) ) {
			seen.add( key );
			out.push( selector );
		}
	}
	return out;
}

/**
 * Iterate the `@extend` custom at-rules directly inside a style rule.
 *
 * @param {Object} rule - A `Rule.style` visitor argument.
 * @return {Array<Object>} The `@extend` nodes (empty when there are none).
 */
function extendNodesOf( rule ) {
	const nested = rule.value.rules;
	if ( ! Array.isArray( nested ) || nested.length === 0 ) {
		return [];
	}
	return nested.filter(
		( node ) =>
			node &&
			node.type === 'custom' &&
			node.value &&
			node.value.name === 'extend'
	);
}

/**
 * Record the extending selectors for every `@extend` inside a rule. Read-only –
 * the rule is not modified (used by the collect pass, whose output is discarded).
 *
 * @param {Object}             rule     - A `Rule.style` visitor argument.
 * @param {Map<string, Array>} registry - `extends` registry to populate.
 * @return {void}
 */
function recordExtends( rule, registry ) {
	for ( const node of extendNodesOf( rule ) ) {
		const target = parseExtendPrelude( node.value.prelude );
		if ( target.kind === 'class' ) {
			throw new Error(
				`@extend .${ target.name } is not supported — extending a real ` +
					'class rule is error-prone. Define an @placeholder and ' +
					`@extend %${ target.name } instead.`
			);
		}
		const key = extendKey( target );
		const list = registry.get( key ) || [];
		for ( const selector of rule.value.selectors ) {
			list.push( cloneSelector( selector ) );
		}
		registry.set( key, list );
	}
}

/**
 * Remove `@extend` custom at-rules from a style rule's nested rules.
 *
 * @param {Object} rule - A `Rule.style` visitor argument.
 * @return {boolean} True when at least one `@extend` node was removed.
 */
function stripExtendNodes( rule ) {
	const nested = rule.value.rules;
	if ( ! Array.isArray( nested ) || nested.length === 0 ) {
		return false;
	}
	const keep = nested.filter(
		( node ) =>
			! (
				node &&
				node.type === 'custom' &&
				node.value &&
				node.value.name === 'extend'
			)
	);
	if ( keep.length !== nested.length ) {
		rule.value.rules = keep;
		return true;
	}
	return false;
}

/**
 * Build the Pass A (collect) visitor.
 *
 * @return {{visitor: Object, registries: Object, used: Function}} Collector.
 */
export function createCollectVisitor() {
	const mixins = new Map();
	const placeholders = new Map();
	const extendsMap = new Map();

	const visitor = {
		Rule: {
			custom: {
				mixin( rule ) {
					mixins.set( rule.prelude.value, rule.body.value );
					return [];
				},
				include() {
					return [];
				},
				placeholder( rule ) {
					placeholders.set( rule.prelude.value, rule.body.value );
					return [];
				},
			},
			style( rule ) {
				recordExtends( rule, extendsMap );
				return undefined;
			},
		},
	};

	return {
		visitor,
		registries: { mixins, placeholders, extends: extendsMap },
		used: () =>
			mixins.size > 0 || placeholders.size > 0 || extendsMap.size > 0,
	};
}

/**
 * Recursively replace `@include` custom at-rules anywhere in a rule list with the
 * expanded mixin body.
 *
 * Lightning CSS 1.33 cannot re-serialize a rule that still contains an
 * unexpanded custom at-rule (`body: null` → "expected an object-like struct
 * named AtRuleBody"), so any rule the apply visitor hands back from `Rule.style`
 * must be free of `@include` first. That only happens for rules that also carry
 * an `@extend`, where the visitor returns the rule before Lightning's own
 * traversal would have expanded the `@include`.
 *
 * @param {Array}             rules  - A `rule.value.rules` array (mutated).
 * @param {Map<string,Array>} mixins - Collected mixin bodies.
 * @return {Array} The rewritten list.
 */
function expandIncludesDeep( rules, mixins ) {
	if ( ! Array.isArray( rules ) ) {
		return rules;
	}
	const out = [];
	for ( const node of rules ) {
		if (
			node &&
			node.type === 'custom' &&
			node.value &&
			node.value.name === 'include'
		) {
			out.push(
				...finalizeNodes(
					expandMixin( node.value.prelude.value, mixins )
				)
			);
		} else {
			if ( node && node.value && Array.isArray( node.value.rules ) ) {
				node.value.rules = expandIncludesDeep(
					node.value.rules,
					mixins
				);
			}
			out.push( node );
		}
	}
	return out;
}

/**
 * Split a `style-block` body into flat declarations and nested rule nodes.
 *
 * @param {Array} body - `rule.body.value` from a `style-block` at-rule.
 * @return {{declarations: Object, rules: Array}} Rule pieces.
 */
function splitStyleBlock( body ) {
	const declarations = [];
	const importantDeclarations = [];
	const rules = [];
	for ( const node of body ) {
		if ( node.type === 'nested-declarations' ) {
			declarations.push( ...node.value.declarations.declarations );
			importantDeclarations.push(
				...( node.value.declarations.importantDeclarations || [] )
			);
		} else {
			rules.push( node );
		}
	}
	return {
		declarations: { declarations, importantDeclarations },
		rules,
	};
}

/**
 * Build the Pass B (apply) visitor from Pass A registries.
 *
 * @param {Object} registries - `{ mixins, placeholders, extends }` from Pass A.
 * @return {Object} A Lightning CSS visitor.
 * @throws {Error} When an `@extend %name` has no matching `@placeholder`.
 */
export function createApplyVisitor( registries ) {
	const { mixins, placeholders, extends: extendsMap } = registries;

	for ( const key of extendsMap.keys() ) {
		if ( key.startsWith( '%' ) && ! placeholders.has( key.slice( 1 ) ) ) {
			throw new Error(
				`@extend %${ key.slice( 1 ) } has no matching @placeholder. ` +
					`Defined: ${
						[ ...placeholders.keys() ].join( ', ' ) || '(none)'
					}`
			);
		}
	}

	return {
		Rule: {
			custom: {
				mixin() {
					return [];
				},
				include( rule ) {
					return finalizeNodes(
						expandMixin( rule.prelude.value, mixins )
					);
				},
				placeholder( rule ) {
					const name = rule.prelude.value;
					const selectors = extendsMap.get( `%${ name }` );
					if ( ! selectors || selectors.length === 0 ) {
						return [];
					}
					const { declarations, rules } = splitStyleBlock(
						rule.body.value
					);
					return {
						type: 'style',
						value: {
							selectors:
								dedupeSelectors( selectors ).map(
									cloneSelector
								),
							declarations: finalizeNodes( declarations ),
							rules: finalizeNodes( rules ),
							loc: rule.loc || {
								source_index: 0,
								line: 0,
								column: 0,
							},
						},
					};
				},
			},
			style( rule ) {
				const changed = stripExtendNodes( rule );

				if ( changed ) {
					// The rule is about to be handed back to Lightning CSS.
					// 1. Expand any @include still in its subtree (Lightning
					//    cannot re-serialize an unexpanded custom at-rule).
					rule.value.rules = expandIncludesDeep(
						rule.value.rules,
						mixins
					);
					// 2. Normalise every value node in the rule – including the
					//    author's own declarations – so `var()`/`env()` round
					//    trip (see scrubForReinjection).
					scrubForReinjection( rule.value );
					return rule;
				}
				return undefined;
			},
		},
	};
}

/**
 * Drop-in replacement for `lightningcss.bundleAsync` that resolves the sass-lite
 * at-rules. Runs a collect pass, then an apply pass; when the stylesheet uses no
 * sass-lite syntax the apply pass is a plain `bundleAsync` with no visitor.
 *
 * @param {Object} options - Full `bundleAsync` options (filename, targets,
 *                         resolver, minify, sourceMap, drafts, …).
 * @return {Promise<Object>} The Lightning CSS result (`{ code, map }`).
 */
export async function bundleAsyncWithSassLite( options ) {
	const customAtRules = {
		...( options.customAtRules || {} ),
		...SASS_LITE_AT_RULES,
	};

	const collector = createCollectVisitor();
	await bundleAsync( {
		...options,
		minify: false,
		sourceMap: false,
		customAtRules,
		visitor: collector.visitor,
	} );

	if ( ! collector.used() ) {
		return bundleAsync( options );
	}

	return bundleAsync( {
		...options,
		customAtRules,
		visitor: createApplyVisitor( collector.registries ),
	} );
}
