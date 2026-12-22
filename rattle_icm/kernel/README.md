# Rattle ICM Verified Kernel

The `kernel` crate contains the structural safety and discrete mass-conservation guards of
**Rattle ICM**, written in plain [Rattle](https://github.com/anthropics/rattle) (`.rt`) with
formal contracts (`requires` / `ensures`) specified and proved in **AnTT** (`specs/Lib.antt`,
`proofs/Invariants.antt`, `proofs/Lib.antt`).

## Verified Contracts

| Function | Contract (`ensures`) | Hydraulic Meaning |
|---|---|---|
| `pipes_valid(pipes, node_count)` | `result ≡ true ↔ specs.PipesValid node_count pipes.now` | Every 1D conduit connects two distinct in-bounds nodes (`us < N`, `ds < N`, `us ≠ ds`), preventing array OOB and zero-length self-loops. |
| `mesh_in_range(tris, vertex_count)` | `result ≡ true ↔ specs.MeshInRange vertex_count tris.now` | Every 2D unstructured TIN triangle names three distinct in-bounds vertices (`a, b, c < V`). |
| `couplings_in_range(links, n1, n2)` | `result ≡ true ↔ specs.CouplingsInRange n1 n2 links.now` | Every 1D–2D manhole coupling refers to a valid 1D node and valid 2D cell. |
| `couplings_valid(links, n1, n2)` | `result ≡ true → specs.CouplingsValid n1 n2 links.now` | All couplings are in bounds **and** `Nodup (link_nodes links)` — no 1D manhole is double-coupled to multiple exchange links. |
| `transfer_conserved(v1, v2, delta, to_2d)` | `result.0 + result.1 ≡ v1 + v2` | Exact discrete millilitre volume transfer between a 1D manhole and a 2D cell: strictly preserves total water volume with non-negative storage on both sides. |

## Building & Proving (x86-64 Linux)

Requires a bootstrapped checkout of `anthropics/rattle` linked at `../third_party/rattle`:

```sh
cd rattle_icm
bazel build //kernel
```

> **Note:** On Windows/macOS where the Linux-only Rattle compiler is not installed locally, the
> exact same hydraulic solver equations and topology/mass-conservation checks can be run and
> verified via `python tools/reference_icm.py --bench`.
