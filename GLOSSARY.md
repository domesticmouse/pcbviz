# PCBViz

Interactive PCB autorouting visualization and experimentation across multiple routing algorithms and KiCad board designs.

## Language

**Board**:
A loaded printed circuit board design containing copper layers, pads, **Non-Plated Through-Holes**, **Board Outlines**, **Keepout Zones**, **Board Cutouts**, **Copper Zones**, **Design Rules**, reference copper, and electrical **Nets**.
_Avoid_: Fixture, PCB file (use those only for the serialized source file on disk)

**Through-Hole Pad (PTH)**:
A plated copper pad on a **Board** with a conductive drilled barrel spanning all copper layers, participating in electrical **Nets** and subject to both copper clearance and hole-to-copper clearance rules.
_Avoid_: Mounting hole, NPTH, via

**Non-Plated Through-Hole (NPTH)**:
An unplated mechanical drill hole on a **Board** (such as a mounting or alignment hole) with no copper plating and no electrical **Net**, enforcing hole-to-copper clearance across all copper layers.
_Avoid_: Pad, plated hole, cutout

**Design Rules**:
The board-wide manufacturing constraints (minimum clearances, track width, via dimensions, hole clearances, and copper-to-edge clearance) and **Net Class** assignments that govern valid copper geometry on a **Board**, loaded from a sibling `.kicad_pro` project file or defaulted when absent.
_Avoid_: Hardcoded constants, global clearance

**Net Class**:
A named rule profile assigning target track width, copper clearance, and through-hole via dimensions to one or more **Nets**, resolved by priority with `Default` as the lowest-priority fallback.
_Avoid_: Net group, wire class

**Keepout Zone**:
A polygonal rule area on one or more copper layers of a **Board** that independently forbids autorouted tracks, through-hole vias, and/or copper pours, tested against copper bodies at zero extra clearance.
_Avoid_: Keepout rect, bounding box, cutout

**Copper Zone**:
A polygonal filled-copper area on one or more copper layers of a **Board** (defined at board or footprint scope) assigned to a **Net**, dynamically poured around foreign copper, **Board Outlines**, **Board Cutouts**, and **Keepout Zones** subject to priority, minimum copper thickness, pad thermal-relief rules, and **Copper Island** removal.
_Avoid_: Ground plane only, polygon pour, zone rect

**Copper Island**:
A contiguous poured region of a **Copper Zone** that has no electrical connection to any same-**Net** pad, track, or via, retained or pruned according to the zone's island removal mode and minimum area threshold.
_Avoid_: Dead copper only, orphan pour, floating net

**Board Outline**:
One or more closed exterior loops on a **Board**'s `Edge.Cuts` layer defining the physical substrate boundary within which all copper must lie.
_Avoid_: Bounding box, board rect, AABB

**Board Cutout**:
An all-layer mechanical opening bounded by an interior closed loop on a **Board**'s `Edge.Cuts` layer (circular, slotted, rectangular, or polygonal) through which no copper — tracks, vias, or pours — may pass.
_Avoid_: Keepout, circular board outline

**Net**:
A named electrical node grouping pads on a **Board** that must be electrically connected.
_Avoid_: Connection, trace, signal

**Connection**:
A single two-pad point-to-point routing task derived from the spanning tree of a **Net** (rendered as a ratsnest airwire while unrouted). A multi-pad **Net** decomposes into one or more **Connections**; stepping by one net in the UI routes one **Connection**.
_Avoid_: Net (when referring to an individual two-pad routing segment)

**Router Phase**:
The autorouter's own lifecycle state for the current **Board** and algorithm: *Idle* (not yet started since load, algorithm switch, or reset), *Searching* (actively expanding a **Connection**), *Iteration Complete* (between **Negotiation Iterations**), *Done* (all **Connections** routed with zero conflicts), or *Failed* (stopped with unrouted **Connections** or remaining conflicts).
_Avoid_: Run mode, app state, paused

**Run Mode**:
The UI execution scheduler's state controlling whether and how the autorouter advances automatically over time: *Idle* (no automatic stepping scheduled — whether paused mid-route, unstarted, or stopped after completion), *Playing* (timed animation), *Solving Connection* (chunked completion of the active **Connection**), or *Solving All* (chunked completion of all remaining **Connections**).
_Avoid_: Router phase, routing state

**Micro-Step**:
A bounded batch of grid-cell expansions advancing the active search for the current **Connection**.
_Avoid_: Tick, frame

**Negotiation Iteration**:
One PathFinder pass over the reroute queue of conflicted or unrouted **Connections**, after which congestion history and overuse penalties are updated before the next pass begins.
_Avoid_: Epoch, round, cycle
