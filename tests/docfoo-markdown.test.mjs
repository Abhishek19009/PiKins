import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Marked} from 'marked';
import katex from 'katex';
import {docfooMath,sourceRanges,docfooHeadingIds} from '../dist/renderer/docfoo/docfoo-markdown.js';

test('heading fragments support punctuation, Unicode, duplicates and slug collisions',()=>{
  assert.deepEqual(docfooHeadingIds(['Course map','1. Architecture & CPU','Course map','日本語 見出し','Course map-1','!!!']),['course-map','1-architecture--cpu','course-map-1','日本語-見出し','course-map-1-1','section']);
});

function fixture(){
  const equations=[],rendered=[];
  const parser=new Marked({gfm:true,breaks:false});
  parser.use(docfooMath((value,display)=>{
    rendered.push(katex.renderToString(value,{output:'mathml',displayMode:display,trust:false,throwOnError:true}));
    equations.push({value,display});return `EQUATION${equations.length}`;
  }));
  return {parser,equations,rendered};
}

for(const slash of ['\\','\\\\'])test(`inline math accepts ${slash.length}-backslash delimiters from OCR`,()=>{
  const {parser,equations}=fixture();
  const source=`Divide by ${slash}(\\sqrt{d_k}${slash}), then pack ${slash}(Q${slash}), ${slash}(K${slash}), and ${slash}(V${slash}).`;
  const html=parser.parse(source);
  assert.deepEqual(equations,[{value:'\\sqrt{d_k}',display:false},...['Q','K','V'].map(value=>({value,display:false}))]);
  assert.equal(html,'<p>Divide by EQUATION1, then pack EQUATION2, EQUATION3, and EQUATION4.</p>\n');
});

for(const slash of ['\\','\\\\'])test(`wrapped inline math accepts ${slash.length}-backslash delimiters`,()=>{
  const {parser,equations}=fixture();
  parser.parse(`The scaling factor is ${slash}(\\frac{1}{\n\\sqrt{d_k}}${slash}).`);
  assert.deepEqual(equations,[{value:'\\frac{1}{\n\\sqrt{d_k}}',display:false}]);
});

test('both bracket display formats and dollars keep TeX commands and matrix line breaks intact',()=>{
  const {parser,equations}=fixture();
  const matrix=String.raw`\begin{matrix}a & b \\ c & d\end{matrix}`;
  parser.parse(`Dollar $x_i$ and **strong \\(Q\\)**.\n\n$$\\sum_i x_i$$\n\n\\[\\sqrt{d_k}\\]\n\n\\\\[${matrix}\\\\]\n`);
  assert.deepEqual(equations,[
    {value:'x_i',display:false},{value:'Q',display:false},
    {value:'\\sum_i x_i',display:true},{value:'\\sqrt{d_k}',display:true},{value:matrix,display:true}
  ]);
});

test('math syntax inside code and escaped numeric references stays literal',()=>{
  const {parser,equations}=fixture();
  const source=String.raw`Inline code: \`\\(Q\\)\` and \`$x_i$\`.

\`\`\`tex
\(Q\)
\\(K\\)
\[V\]
$$x$$
\`\`\`

References \[14, 31\] and \\[22\\].

\[14, 31\]

\\[22\\]
`.replaceAll('\\`','`');
  const html=parser.parse(source);
  assert.deepEqual(equations,[]);
  assert.match(html,/<code>\\\\\(Q\\\\\)<\/code>/);
  assert.match(html,/References/);
  assert.match(html,/14, 31/);assert.match(html,/22/);
});

test('unclosed math never swallows another paragraph',()=>{
  const {parser,equations}=fixture();
  const html=parser.parse('Unclosed \\(x\n\nNext paragraph \\(Q\\).');
  assert.deepEqual(equations,[{value:'Q',display:false}]);
  assert.match(html,/<p>Unclosed/);assert.match(html,/<p>Next paragraph EQUATION1\.<\/p>/);
});

test('actual Papers scan decodes escaped TeX bodies and redundant display delimiters',()=>{
  const source=readFileSync(new URL('./fixtures/docfoo-ocr-math.md',import.meta.url),'utf8');
  const {parser,equations,rendered}=fixture();
  parser.parse(source);
  assert.equal(equations.length,18);
  assert.equal(equations[0].value,String.raw`\sqrt{d_k}`);
  assert.equal(equations[7].value,String.raw`q \cdot k = \sum_{i=1}^{d_k} q_i k_i`);
  assert.equal(equations[10].value,String.raw`W_i^Q \in \mathbb{R}^{d_{\text{model}} \times d_k}`);
  assert.equal(equations[11].value,String.raw`W_i^K \in \mathbb{R}^{d_{\text{model}} \times d_k}`);
  assert.equal(equations[12].value,String.raw`W_i^V \in \mathbb{R}^{d_{\text{model}} \times d_v}`);
  assert.equal(equations[13].value,String.raw`W^O \in \mathbb{R}^{h d_v \times d_{\text{model}}}`);
  assert.equal(equations[15].value,String.raw`d_k = d_v = d_{\text{model}}/h = 64`);
  assert.equal(equations[16].value,String.raw`PE_{(pos,2i+1)} = cos(pos/10000^{2i/d_{model}})`);
  assert.equal(equations[17].value,String.raw`lrate = d_{\mathrm{model}}^{-0.5} \cdot \min(step\_num^{-0.5}, step\_num \cdot warmup\_steps^{-1.5})\tag{3}`);
  assert.match(rendered[0],/<msqrt>/);assert.match(rendered[0],/<msub>/);
  assert.match(rendered[7],/∑/);assert.match(rendered[7],/<msub>/);
  assert.match(rendered[10],/∈/);assert.match(rendered[10],/mathvariant="double-struck"|ℝ/);
  const tokens=parser.lexer(source),ranges=sourceRanges(source,tokens);
  assert.equal(tokens.map(token=>token.raw).join(''),source);
  assert.equal(ranges.at(-1).end,source.trimEnd().split('\n').length);
});

test('Markdown-escaped matrices decode one layer without destroying TeX row breaks',()=>{
  const {parser,equations}=fixture();
  const matrix=String.raw`\begin{matrix}a & b \\ c & d\end{matrix}`;
  const escaped=matrix.replace(/[\\{}_]/g,char=>'\\'+char);
  parser.parse(`\\\\[${escaped}\\\\]\n`);
  assert.deepEqual(equations,[{value:matrix,display:true}]);
});

test('OCR math tokens retain original 1-based source ranges',()=>{
  const {parser}=fixture();
  const source='# Attention\n\nPacked \\\\(Q\\\\) and wrapped \\(x +\ny\\).\n\n\\\\[\\sum_i x_i\\\\]\n\nLast paragraph.\n';
  const tokens=parser.lexer(source),ranges=sourceRanges(source,tokens);
  const relevant=tokens.flatMap((token,index)=>token.type==='space'?[]:[{type:token.type,...ranges[index]}]);
  assert.deepEqual(relevant,[{type:'heading',start:1,end:1},{type:'paragraph',start:3,end:4},{type:'docfooBlockMath',start:6,end:6},{type:'paragraph',start:8,end:8}]);
  assert.equal(tokens.map(token=>token.raw).join(''),source);
});
