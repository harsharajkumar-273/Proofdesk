/**
 * The workspace behind "Try Demo": a small but real PreTeXt article, so a visitor
 * sees what authoring in Proofdesk is like without signing in or installing
 * anything. It renders with the in-browser compiler (see wasmCompiler.ts), so it
 * only uses elements that compiler supports.
 *
 * `String.raw` keeps the LaTeX backslashes as written; `\amp` is PreTeXt's
 * alignment marker.
 */

/** The file a visitor lands in. */
export const DEMO_MAIN_FILE = 'main.ptx';

export const DEMO_MAIN_PTX = String.raw`<?xml version="1.0" encoding="UTF-8" ?>
<pretext xml:lang="en-US">
  <article xml:id="orthogonality">
    <title>When Are Two Vectors Perpendicular?</title>

    <introduction>
      <p>
        This is a small, real PreTeXt article. Edit anything on the left and the
        preview on the right updates as you type, math included.
      </p>
    </introduction>

    <section xml:id="sec-dot-product">
      <title>The dot product</title>

      <definition xml:id="def-dot-product">
        <title>Dot product</title>
        <statement>
          <p>
            For vectors <m>u = (u_1, \dots, u_n)</m> and
            <m>v = (v_1, \dots, v_n)</m> in <m>\mathbb{R}^n</m>, the
            <term>dot product</term> is
            <me>u \cdot v = u_1 v_1 + u_2 v_2 + \cdots + u_n v_n.</me>
          </p>
        </statement>
      </definition>

      <example xml:id="ex-dot-product">
        <statement>
          <p>
            Let <m>u = (1, 2, 3)</m> and <m>v = (4, -5, 6)</m>. Then
            <me>u \cdot v = 1\cdot 4 + 2\cdot(-5) + 3\cdot 6 = 12.</me>
          </p>
        </statement>
      </example>

      <remark>
        <p>Change a number in the example above and watch the result update.</p>
      </remark>
    </section>

    <section xml:id="sec-perpendicular">
      <title>Perpendicular vectors</title>

      <p>
        Two vectors are <term>perpendicular</term> exactly when their dot
        product is zero. That one fact gives a clean proof of the Pythagorean
        theorem for vectors.
      </p>

      <theorem xml:id="thm-pythagoras">
        <title>Pythagorean theorem</title>
        <statement>
          <p>
            If <m>u \cdot v = 0</m>, then
            <m>\|u + v\|^2 = \|u\|^2 + \|v\|^2</m>.
          </p>
        </statement>
        <proof>
          <p>Expand the square using the dot product:</p>
          <md>
            <mrow>\|u + v\|^2 \amp = (u + v) \cdot (u + v)</mrow>
            <mrow>\amp = u \cdot u + 2\, u \cdot v + v \cdot v</mrow>
            <mrow>\amp = \|u\|^2 + \|v\|^2,</mrow>
          </md>
          <p>because <m>u \cdot v = 0</m>.</p>
        </proof>
      </theorem>

      <p>Perpendicular vectors turn up everywhere:</p>
      <ul>
        <li><p>projecting one vector onto another,</p></li>
        <li><p>least-squares fitting, and</p></li>
        <li><p>orthogonal bases such as the <term>Fourier basis</term>.</p></li>
      </ul>

      <exercise xml:id="ex-find-t">
        <statement>
          <p>
            For which value of <m>t</m> are <m>(1, t, 2)</m> and
            <m>(3, 4, -1)</m> perpendicular?
          </p>
        </statement>
        <hint>
          <p>Set their dot product equal to zero.</p>
        </hint>
        <solution>
          <p>
            The dot product is <m>3 + 4t - 2 = 4t + 1</m>, which is zero
            exactly when <m>t = -\tfrac{1}{4}</m>.
          </p>
        </solution>
      </exercise>
    </section>
  </article>
</pretext>
`;

export const DEMO_README = `# Proofdesk demo

This workspace runs entirely in your browser. Open \`main.ptx\` and start typing:
the preview next to the editor re-renders as you go, using PreTeXt compiled in
the browser with WebAssembly. No account and no server are involved.

Your edits are kept in this browser only (local storage) and are never uploaded.

## What the demo leaves out

These need a signed-in workspace backed by a GitHub repository:

- full PreTeXt builds on the server (the preview here covers common elements,
  not every PreTeXt feature)
- committing and pushing to GitHub
- real-time editing with co-authors
- shareable preview links and PDF export

Sign in with GitHub from the home page to try those on your own textbook.
`;

export const DEMO_FILES: Record<string, string> = {
  [DEMO_MAIN_FILE]: DEMO_MAIN_PTX,
  'README.md': DEMO_README,
};

export const DEMO_TREE = Object.entries(DEMO_FILES).map(([path, content]) => ({
  name: path,
  path,
  type: 'file' as const,
  size: content.length,
}));
