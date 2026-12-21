# Hireable — From interview feedback to Explain It Twice

Three-minute local walkthrough with fictional examples and an English voice generated with Kokoro (af_heart). The transcript follows the recording. See the [gallery](platform/README.md) for the data sources and limits of each screen.

**00:00**  Can you explain why your code works when two people try to book the last seat?

**00:05**  Hireable connects placement prep to that question. We're using local demo screens and sample data.

**00:12**  Here’s a backend engineer’s résumé and LinkedIn profile.

**00:16**  A local model reviewed both. The résumé mentions an order service, but how was it built?

**00:21**  Add the architecture and a code link. The suggested headline names tools the candidate actually used.

**00:28**  Here, Hireable found setup instructions in our public GitHub repository.

**00:33**  The LeetCode score uses example counts across three difficulty levels.

**00:38**  Projects combine a live link, code quality, and documentation.

**00:42**  Improving just the docs moves this example from eighty-two to eighty-six.

**00:47**  A Python role matches our sample profile. I'll move it from saved to applied.

**00:53**  Now, let's practice for that role.

**00:56**  I can set the interview length, difficulty, and topics, or add my own instructions.

**01:03**  I'll choose text mode and a local model, with a focus on concurrent bookings.

**01:10**  Here's a live excerpt. I build booking services with Python and Postgres.

**01:16**  How did I handle the tricky part? I'll give a short answer. I used transactions.

**01:22**  Watch the follow-up. It asks for the steps I took. Just naming a tool leaves a gap.

**01:29**  There's also a coding round. For Two Sum, I'll paste a solution that remembers each number's index.

**01:36**  Run it against the examples. All four pass. But can I explain my approach?

**01:43**  Here's an earlier completed interview. Technical depth scored forty out of a hundred.

**01:49**  Our addition for Construct Ed is Explain It Twice. It turns that follow-up into practice.

**01:55**  Two requests compete for one seat. Before I see the trace, I'll predict zero left and one confirmation.

**02:02**  My reasoning is simple. Only one seat exists. I'll commit that answer so I can check it later.

**02:10**  Now, step through the requests. Both read one seat before either changes the count.

**02:17**  Both write zero. Both get confirmed. I predicted the count correctly, but missed the second promise.

**02:24**  Let's check availability and take the seat in one atomic update. Confirm only after a successful change commits.

**02:32**  Across six possible orders, the original fails four times. The fix protects all six in this model.

**02:39**  Now two readers want the last library copy. Can I explain the risk without replaying the example?

**02:46**  I'll protect the loan with one conditional update and tell the second reader the copy is unavailable.

**02:53**  Both explanations stay unscored. A teacher can ask, what made that second promise possible?
