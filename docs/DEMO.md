# Rainier in two minutes

**Before presenting** · Open the [live demo](https://rainier-commute.vercel.app) and pre-check **Bainbridge → Seattle** in a second tab so you can show a real result if the stage check runs long. Start the [local fixture mode](../README.md#quickstart) in a third tab for the wind-cancellation scenario. Open its Generative view once to warm the renderer downloads. Keep the **Demo mode** badge visible when using fixtures.

| Time | On screen | Talk track |
| --- | --- | --- |
| **0:00–0:15** | Start on the Puget Sound map. Click **Bainbridge → Seattle** to check the 7:55 a.m. ferry. | “Before you drive to the Bainbridge dock, you need to know if your sailing is running and what could affect the rest of your trip. Rainier checks the crossing, weather, and Seattle connections in one place.” |
| **0:15–0:35** | Let the map zoom into the route. Point to the ferry loader and one live tool step. Switch to the pre-checked live tab if the request is still running. | “Claude starts with official advisories. Monid reads the operator pages and checks hazards, local news, and venue schedules in parallel. Claude can make a follow-up search and then submits a structured brief.” |
| **0:35–0:55** | Read the live verdict and its first advice line. Expand **Completed checks** and point to one source in the brief or **Sources**. | “Here's the decision for this departure and the next step I'd take. I can open the source behind the result and see which checks completed.” |
| **0:55–1:20** | Switch to the labeled fixture tab. Show the canceled 7:55 sailing, wind advisory, and Kingston–Edmonds Plan B. Move the what-if slider one or two steps. | “This is our simulated wind cancellation. The board flags the lost sailing and suggests checking Kingston–Edmonds as an alternate. I can explore a later departure using the evidence already gathered, then confirm the schedule before leaving.” |
| **1:20–1:45** | Open **Generative view**, point to **SoundMap**, and expand **How this was built**. | “In live mode, Claude streams this layout as OpenUI Lang. The map, advice, and citations are bound to the trip brief. Here you can see the program that composed the view.” |
| **1:45–2:00** | Return to the departure board. Tap **Share** to show the share sheet or download. | “I can send this departure decision to the person waiting on the other side. Rainier was built in Seattle for the Ready for Anything track.” |

If the network drops, show the fixture tab from the first check and identify it as a simulation. Use the **Bainbridge → Seattle** preset for the wind example. The separate **Try a simulated disruption** button shows a vessel issue.
