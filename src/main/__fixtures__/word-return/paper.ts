// The paper used by the returned-Word-file fixtures (make-fixtures.test.ts writes them, word-return.test.ts reads them).
export const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{Timing Paper}
\author{Austin}
\begin{document}
\maketitle

\section{Introduction}
The cat sat on the mat.
It was \emph{very} happy, see Fig.~\ref{fig:a} and $x^2$.
We use 50\% of the data \& more.

This sentence will be deleted.
The final sentence stays.
\begin{equation}
  E = mc^2 \label{eq:e}
\end{equation}
After the equation we continue.\footnote{A footnote about cats.}

\input{sections/method}

\begin{figure}
  \centering
  \caption{A caption about cats.}
  \label{fig:a}
\end{figure}
Last words of the paper.
\end{document}
`

export const METHOD = String.raw`\section{Method}
We measured the time of each run.
Results were noisy but useful.
`

/** Where your own comment (sent with the copy) is. */
export const OUR_COMMENT = { from: MAIN.indexOf('final sentence'), to: MAIN.indexOf('final sentence') + 'final sentence'.length, text: 'Is this needed?' }
