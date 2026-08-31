/* eslint-env es6, jest */

/**
 * External dependencies
 */
import { transform } from 'lightningcss';

/**
 * Internal dependencies
 */
import {
	SASS_LITE_AT_RULES,
	needsSassLite,
	parseExtendPrelude,
	extendKey,
	expandMixin,
	createCollectVisitor,
	createApplyVisitor,
} from '../lib/css-sass-lite.js';

/**
 * Compile a CSS string through both sass-lite passes and return minified output.
 *
 * @param {string} css - Source CSS.
 * @return {string} Compiled, minified CSS.
 */
function compile( css ) {
	const code = Buffer.from( css );
	const collector = createCollectVisitor();
	transform( {
		filename: 'test.css',
		code,
		customAtRules: SASS_LITE_AT_RULES,
		visitor: collector.visitor,
	} );
	const result = transform( {
		filename: 'test.css',
		code,
		minify: true,
		customAtRules: SASS_LITE_AT_RULES,
		visitor: createApplyVisitor( collector.registries ),
	} );
	return result.code.toString();
}

describe( 'needsSassLite', () => {
	test.each( [
		[ '.a { @include button; }', true ],
		[ '@mixin b { color: red; }', true ],
		[ '.a { @extend %card; }', true ],
		[ '@placeholder card { color: red; }', true ],
		[ '.a { color: red; }', false ],
		[ '.included { animation: x; }', false ],
	] )( '%s -> %s', ( css, expected ) => {
		expect( needsSassLite( css ) ).toBe( expected );
	} );
} );

describe( 'parseExtendPrelude', () => {
	const prelude = ( ...tokens ) => ( {
		value: tokens.map( ( t ) => ( { type: 'token', value: t } ) ),
	} );

	test( 'bare ident is a placeholder', () => {
		expect(
			parseExtendPrelude( prelude( { type: 'ident', value: 'card' } ) )
		).toEqual( { kind: 'placeholder', name: 'card' } );
	} );

	test( '%ident is a placeholder', () => {
		expect(
			parseExtendPrelude(
				prelude(
					{ type: 'delim', value: '%' },
					{ type: 'ident', value: 'card' }
				)
			)
		).toEqual( { kind: 'placeholder', name: 'card' } );
	} );

	test( '.ident is a class', () => {
		expect(
			parseExtendPrelude(
				prelude(
					{ type: 'delim', value: '.' },
					{ type: 'ident', value: 'cta' }
				)
			)
		).toEqual( { kind: 'class', name: 'cta' } );
	} );

	test( 'compound / multi-token target throws', () => {
		expect( () =>
			parseExtendPrelude(
				prelude(
					{ type: 'delim', value: '.' },
					{ type: 'ident', value: 'a' },
					{ type: 'delim', value: '.' },
					{ type: 'ident', value: 'b' }
				)
			)
		).toThrow( /@extend supports only/ );
	} );

	test( 'extendKey', () => {
		expect( extendKey( { kind: 'placeholder', name: 'x' } ) ).toBe( '%x' );
		expect( extendKey( { kind: 'class', name: 'x' } ) ).toBe( '.x' );
	} );
} );

describe( 'expandMixin', () => {
	test( 'flat body', () => {
		const mixins = new Map( [ [ 'a', [ { type: 'decl' } ] ] ] );
		expect( expandMixin( 'a', mixins ) ).toEqual( [ { type: 'decl' } ] );
	} );

	test( 'nested @include is resolved', () => {
		const mixins = new Map( [
			[ 'base', [ { type: 'decl', id: 'base' } ] ],
			[
				'button',
				[
					{
						type: 'custom',
						value: {
							name: 'include',
							prelude: { type: 'custom-ident', value: 'base' },
						},
					},
					{ type: 'decl', id: 'button' },
				],
			],
		] );
		expect( expandMixin( 'button', mixins ) ).toEqual( [
			{ type: 'decl', id: 'base' },
			{ type: 'decl', id: 'button' },
		] );
	} );

	test( 'cycle throws', () => {
		const mixins = new Map( [
			[
				'a',
				[
					{
						type: 'custom',
						value: {
							name: 'include',
							prelude: { type: 'custom-ident', value: 'b' },
						},
					},
				],
			],
			[
				'b',
				[
					{
						type: 'custom',
						value: {
							name: 'include',
							prelude: { type: 'custom-ident', value: 'a' },
						},
					},
				],
			],
		] );
		expect( () => expandMixin( 'a', mixins ) ).toThrow( /cycle/ );
	} );

	test( 'undefined mixin throws', () => {
		expect( () => expandMixin( 'nope', new Map() ) ).toThrow(
			/undefined @mixin "nope"/
		);
	} );
} );

describe( '@mixin / @include', () => {
	test( 'splices the mixin body at the call site', () => {
		const out = compile(
			`@mixin button { color: red; padding: 4px; }
			 .a { @include button; background: blue; }`
		);
		expect( out ).toBe( '.a{color:red;padding:4px;background:#00f}' );
	} );

	test( 'the @mixin definition is not emitted', () => {
		const out = compile( `@mixin b { color: red; } .a { color: green; }` );
		expect( out ).toBe( '.a{color:green}' );
	} );

	test( 'parameters via custom properties with var() fallback', () => {
		const out = compile(
			`@mixin box { background: var(--box-bg, #fff); }
			 .a { --box-bg: red; @include box; }
			 .b { @include box; }`
		);
		expect( out ).toContain(
			'.a{--box-bg:red;background:var(--box-bg,#fff)}'
		);
		expect( out ).toContain( '.b{background:var(--box-bg,#fff)}' );
	} );

	test( 'var() with no fallback round-trips without a trailing comma', () => {
		const out = compile(
			`@mixin box { color: var(--c); padding: calc(var(--p) + 2px); }
			 .a { @include box; }`
		);
		expect( out ).toBe( '.a{color:var(--c);padding:calc(var(--p) + 2px)}' );
	} );

	test( 'var() inside a nested rule / @media in the mixin body', () => {
		const out = compile(
			`@mixin resp {
				color: var(--c, red);
				@media (min-width: 40em) { color: var(--c-lg, blue); }
			 }
			 .a { @include resp; }`
		);
		expect( out ).toContain( '.a{color:var(--c,red)' );
		expect( out ).toContain( '@media (width>=40em)' );
		expect( out ).toContain( 'color:var(--c-lg,blue)' );
	} );

	test( 'nested @include inside a @mixin body', () => {
		const out = compile(
			`@mixin base { color: red; }
			 @mixin button { @include base; padding: 4px; }
			 .a { @include button; }`
		);
		expect( out ).toBe( '.a{color:red;padding:4px}' );
	} );

	test( 'a mixin used twice does not alias', () => {
		const out = compile(
			`@mixin m { color: red; }
			 .a { @include m; }
			 .b { @include m; }`
		);
		expect( out ).toBe( '.a{color:red}.b{color:red}' );
	} );
} );

describe( '@placeholder / @extend', () => {
	test( 'two consumers produce one grouped rule, no duplicated declarations', () => {
		const out = compile(
			`@placeholder card { border-radius: 4px; background: #fff; }
			 .post-card { color: #111; @extend %card; }
			 .widget { @extend %card; }`
		);
		expect( out ).toContain( '.post-card{color:#111}' );
		// one grouped rule carrying both placeholder declarations
		expect( out ).toMatch(
			/\.post-card,\.widget\{[^}]*border-radius:4px[^}]*\}/
		);
		expect( out ).toMatch(
			/\.post-card,\.widget\{[^}]*background:#fff[^}]*\}/
		);
		// each placeholder declaration is emitted exactly once
		expect( out.match( /border-radius:4px/g ) ).toHaveLength( 1 );
		expect( out.match( /background:#fff/g ) ).toHaveLength( 1 );
	} );

	test( 'bare-ident @extend target resolves to the placeholder', () => {
		const out = compile(
			`@placeholder card { color: red; }
			 .a { @extend card; }`
		);
		expect( out ).toBe( '.a{color:red}' );
	} );

	test( 'an unextended @placeholder emits nothing', () => {
		const out = compile(
			`@placeholder unused { color: red; }
			 .a { color: green; }`
		);
		expect( out ).toBe( '.a{color:green}' );
	} );

	test( '@extend of a real class throws (use a %placeholder instead)', () => {
		expect( () =>
			compile(
				`.cta { color: red; }
				 .alert { @extend .cta; }`
			)
		).toThrow( /@extend \.cta is not supported/ );
	} );

	test( 'compound extender selectors are grouped verbatim', () => {
		const out = compile(
			`@placeholder card { color: red; }
			 .a.b { @extend %card; }
			 main > .c { @extend %card; }`
		);
		expect( out ).toBe( '.a.b,main>.c{color:red}' );
	} );

	test( '@extend %missing throws with the list of placeholders', () => {
		expect( () =>
			compile(
				`@placeholder real { color: red; }
				 .a { @extend %ghost; }`
			)
		).toThrow( /@extend %ghost has no matching @placeholder/ );
	} );

	test( 'a rule that both @extends and @includes compiles cleanly', () => {
		const out = compile(
			`@mixin br { border: 0; appearance: none; }
			 @placeholder card { border-radius: 4px; }
			 .panel { @extend %card; @include br; padding: 1rem; }
			 .aside { @extend %card; }`
		);
		expect( out ).toContain( '.panel,.aside{border-radius:4px}' );
		expect( out ).toMatch(
			/\.panel\{[^}]*border:0[^}]*padding:1rem[^}]*\}/
		);
	} );

	test( 'a rule that @extends a placeholder and also has var() declarations', () => {
		const out = compile(
			`@placeholder card { border-radius: 4px; }
			 .panel { @extend %card; padding: var(--pad); gap: var(--g, 8px); }`
		);
		expect( out ).toContain( '.panel{border-radius:4px}' );
		expect( out ).toContain( 'padding:var(--pad)' );
		expect( out ).toContain( 'gap:var(--g,8px)' );
		expect( out ).not.toContain( 'var(--pad,)' );
	} );

	test( 'nested rule inside a placeholder body is carried onto the grouped rule', () => {
		const out = compile(
			`@placeholder card { color: red; &:hover { color: blue; } }
			 .a { @extend %card; }
			 .b { @extend %card; }`
		);
		// Grouped selector, with the nested rule kept as native nesting
		// (& resolves to :is(.a, .b) in the browser).
		expect( out ).toMatch( /\.a,\.b\{color:red;&:hover\{color:#00f\}\}/ );
	} );
} );

describe( 'stability', () => {
	test( 'compiling twice is deterministic (no re-visit growth)', () => {
		const css = `@placeholder cta { color: red; } .alert { @extend %cta; } .warn { @extend %cta; }`;
		expect( compile( css ) ).toBe( compile( css ) );
		expect( compile( css ) ).toBe( '.alert,.warn{color:red}' );
	} );

	test( 'a stylesheet with no sass-lite syntax is unchanged', () => {
		const out = compile( '.a { color: red; } .b { color: green; }' );
		expect( out ).toBe( '.a{color:red}.b{color:green}' );
	} );
} );
