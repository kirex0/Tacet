<p align="center">
  <img src="../docs/assets/mascot-thinking.svg" width="128" alt="">
</p>

<h1 align="center">Research reports</h1>

<p align="center">
  What a cloud version of Tacet would need, researched before any of it is built.
  <br>
  <a href="../README.md">Tacet</a>
  &nbsp;·&nbsp;
  <a href="../docs/README.md">Documentation</a>
  &nbsp;·&nbsp;
  <a href="../design">Design notes</a>
</p>

<br>

| Report | The answer in one line | Written | Reading time |
| --- | --- | --- | --- |
| **[Where to run Tacet cloud workers](Where%20to%20run%20Tacet%20cloud%20workers.md)**<br><sub>Build the worker seam, then choose ECS</sub> | ECS on Fargate first, one task per worker, behind a new workspace seam; EKS isolated pods when workers need Docker or per-worker egress rules. | 23 Nov 2026 | 64 min |
| **[Tacet cloud testing with AWS emulation](Tacet%20cloud%20testing%20with%20AWS%20emulation.md)**<br><sub>Emulate Tacet's AWS seams, not its workers</sub> | Use AWS Emulator for provider contract tests on Linux CI; it cannot test workers, security or a full CDK deployment. | 23 Nov 2026 | 26 min |
| **[AWS mock setup guide](AWS%20mock%20setup%20guide.md)**<br><sub>Setting up a mock AWS to try a hosted Tacet</sub> | A step-by-step draft: run AWS Emulator on a Linux machine and lay out where a hosted Tacet would keep everything. | 24 Nov 2026 | 11 min |

The testing report came first. The workers report builds on it but restates what it needs, so each stands alone. The guide is the hands-on follow-up: it sets up the emulator the testing report recommends.

> [!NOTE]
> **How these were made.** The two research reports are syntheses of the notes kept in [`research_notes/`](../research_notes), and every claim in them is labelled by how it was checked: read first-hand, read through a summary or a search excerpt, Tacet's own source, or inference. Neither ran Tacet, the emulator or AWS. The guide says which of its steps were run.

<br>

<p align="center">
  <img src="../docs/assets/mascot-bow.svg" width="88" alt="">
</p>
