# Weekly Sync Agent — Lightweight Batch Pipeline Refactor

## Objective

Modify the existing Weekly Sync Agent to support independent batch processing with overlapping execution.

Currently, CP-01 takes approximately three hours per batch. All 10 batches must finish syncing before CP-02 through CP-06 begin, creating unnecessary waiting time.

## New Execution Model

Each batch should have its own CP-01 through CP-06 lifecycle.

- Start Batch 01 CP-01.
- Once Batch 01 completes CP-01, immediately start its CP-02 through CP-06.
- At the same time, start Batch 02 CP-01.
- Continue this pattern through Batch 10.

```text
Batch 01: [CP-01] → [CP-02 → CP-03 → CP-04 → CP-05 → CP-06]
Batch 02:           [CP-01] → [CP-02 → ... → CP-06]
Batch 03:                     [CP-01] → [CP-02 → ... → CP-06]
...
Batch 10:                               ...
```

## Implementation Requirements

- Use two independent workers:
  - **Sync Worker:** Executes CP-01 sequentially across batches.
  - **Processing Worker:** Executes CP-02 through CP-06 for completed sync batches.
- Maintain independent checkpoint progress for each batch.
- Allow failed batches to resume from their last incomplete checkpoint.
- A failed batch should not unnecessarily block other batches.
- Preserve existing backup, logging, retry and resume functionality.
- Support running an individual batch independently.
- Review existing checkpoint dependencies and make only the necessary changes for batch-level execution. Keep genuinely global operations at the end of the weekly run.
- Preserve existing business logic.

## Keep It Lightweight

This is an orchestration refactor, not a complete redesign.

- Do not over-engineer the solution.
- Do not introduce new infrastructure or external dependencies.
- Do not introduce additional guardrails, validation gates, health checks or monitoring systems.
- Do not build a complex task queue or scheduling framework.
- Do not introduce unnecessary abstraction layers.
- Do not expand automated test coverage as part of this task.
- Reuse existing scripts, functions and checkpoint mechanisms whenever possible.
- Use simple process execution and a lightweight batch queue.

## Expected Outcome

The Weekly Sync Agent should automatically process completed batches while subsequent batches are syncing, reducing overall execution time and allowing completed batches to become available much earlier.

Inspect the existing implementation and proceed directly with the simplest practical refactor. Update the existing documentation to reflect the new execution model.

Keep all changes local. Do not commit or push to GitHub.

**Key principle:** Change how the checkpoints are orchestrated, not how they work. Two workers, independent batch checkpoints, and minimal changes to the existing implementation.
