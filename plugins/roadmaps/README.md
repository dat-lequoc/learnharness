# Roadmaps

Enable **Roadmaps** under Settings → Core plugins. Open the sidebar item and choose **New roadmap**. Enter a title alone, paste an outline (indent children and put links last), or preview a public YouTube playlist. Only a complete single-page playlist is imported. For a longer series paste the complete syllabus. Review the draft, then choose **Save roadmap**.

**Ask AI for a draft** sends the topic, optional source text and summaries of saved roadmaps to the configured cheap model (strong when no cheap slot is configured). Usage can incur cost. For research, ask a LearnHarness tutor to research the course and propose a roadmap. The tutor can read roadmap progress and submit a draft. You decide whether to save it.

Expand a step to add notes, a resource, a prerequisite or a linked lesson. Drag a branch onto the middle of a row to nest it, or onto an edge to reorder. The Parent field and Move buttons work with a keyboard or touch. Each checkmark, including a parent, is independent. Completion counts checked steps and the history lists their dates. Archive finished plans to put them aside.

Data lives in the active profile under core-plugin-data/roadmaps. The desktop and Android clients use the same versioned plugin operations. Conflicting changes require a learner decision. The server retains the most recent 512 successful request receipts.

On Evolving Brain v0.7.0 or later, connect to the same LearnHarness profile and open **Home → Roadmaps**. Pull updates with **Sync**. The phone queues local edits through disconnection. When two versions conflict, choose **Keep both** for a separate phone copy or **Use server** to review discarding local edits. For an outline created before connecting, open **On this phone** and choose **Copy to LearnHarness**. Checkmarks carry over. Relink lessons in the new account.
