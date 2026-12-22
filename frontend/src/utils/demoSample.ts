/**
 * A short PreTeXt chapter shown on the demo page when the full prebuilt textbook
 * is not available (still building, or the server has no build tooling).
 *
 * It is rendered in the browser by the same draft compiler the editor uses, so
 * the demo works with no server build, no account and no GitHub access. It is
 * deliberately small and sticks to elements the draft compiler draws.
 */
export const DEMO_SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<pretext>
  <book xml:id="demo-book">
    <title>Linear Algebra, a sample</title>
    <chapter xml:id="ch-systems">
      <title>Systems of linear equations</title>
      <introduction>
        <p>
          A <term>linear equation</term> in the unknowns <m>x_1, \\dots, x_n</m> has the form
          <me>a_1 x_1 + a_2 x_2 + \\cdots + a_n x_n = b.</me>
          This page was written in PreTeXt and is drawn in your browser: nothing was sent to a server.
        </p>
      </introduction>
      <section xml:id="sec-solutions">
        <title>What a solution looks like</title>
        <p>
          A system can have no solution, exactly one, or infinitely many. The theorem
          below gives the precise statement.
        </p>
        <theorem xml:id="thm-count">
          <title>Number of solutions</title>
          <statement>
            <p>A linear system has either zero, one, or infinitely many solutions.</p>
          </statement>
          <proof>
            <p>
              If it has two different solutions <m>u</m> and <m>v</m>, then every point
              <m>u + t(v - u)</m> on the line through them is also a solution, and there
              are infinitely many such points.
            </p>
          </proof>
        </theorem>
        <example xml:id="eg-one-solution">
          <title>A unique solution</title>
          <statement>
            <p>Solve <m>x + y = 3</m> and <m>x - y = 1</m>.</p>
          </statement>
          <solution>
            <p>Adding the equations gives <m>2x = 4</m>, so <m>x = 2</m> and <m>y = 1</m>.</p>
          </solution>
        </example>
      </section>
      <section xml:id="sec-practice">
        <title>Practice</title>
        <exercise xml:id="ex-parallel">
          <statement>
            <p>Why does <m>x + y = 1</m> together with <m>x + y = 2</m> have no solution?</p>
          </statement>
          <hint>
            <p>Can a single number <m>x + y</m> equal both <m>1</m> and <m>2</m>?</p>
          </hint>
        </exercise>
        <ul>
          <item><p>Want to edit this page? Sign in with GitHub to open the full editor.</p></item>
        </ul>
      </section>
    </chapter>
  </book>
</pretext>
`;
