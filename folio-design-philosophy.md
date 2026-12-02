# Folio --- Design Philosophy

> **A quiet, precise, beautifully crafted workspace for photography.**

This document is the visual and interaction-design north star for
**Folio**, a cross-platform desktop application for browsing and viewing
local photographs. It is intended to accompany Benji Taylor's
**Stageshow** design skill and guide design exploration, interface
prototypes, product demos, and implementation decisions.

It describes the product's design philosophy---not a replacement for
Folio's product requirements, functional specifications, or technical
architecture.

------------------------------------------------------------------------

## 1. The central idea

Folio should feel like a product whose every detail has been considered.

The ambition is to combine:

-   **Arc's spatial confidence:** distinctive navigation, a strong sense
    of place, thoughtful use of space, and a cohesive desktop
    experience.
-   **Craft's refinement:** typography, rhythm, whitespace, surface
    treatment, visual hierarchy, and an exceptional level of finish.
-   **The precision of excellent developer tools:** consistency,
    restraint, clarity, and controls that feel purposeful.
-   **The character of photography itself:** images provide the colour,
    texture, emotion, and visual richness. The interface should make
    room for them.

Folio is not a traditional photo-management interface, a generic file
browser, or a web dashboard squeezed into a desktop window. It should
feel like a considered creative workspace: calm and approachable, but
precise and capable.

### The design test

At every stage, ask:

1.  Does this feel like a real, coherent desktop product?
2.  Does it make the photographs more enjoyable to browse?
3.  Is every visible element earning its place?
4.  Does the detail feel intentional rather than decorative?
5.  Does the interface remain clear and composed in both light and dark
    themes?

If a design decision adds visual noise without improving comprehension,
usability, or character, leave it out.

------------------------------------------------------------------------

## 2. Reference DNA

These references are sources of principles, not templates to copy.

### Arc --- spatial organization and product identity

Look to Arc for:

-   A distinctive, well-composed navigation experience.
-   A strong relationship between the sidebar and main content.
-   Compact controls that remain easy to understand.
-   A desktop interface that feels like a unified environment rather
    than a collection of panels.
-   Small interaction details that make the product feel alive and
    considered.

**Apply to Folio:** make folder navigation feel like an intentional part
of Folio's identity. The sidebar should have a clear hierarchy, feel
comfortable to use, and be collapsible without making the rest of the
interface feel compromised.

### Craft --- typography and refinement

Look to Craft for:

-   Excellent typographic hierarchy.
-   Deliberate spacing and alignment.
-   Surfaces that feel calm and tactile.
-   A clear distinction between primary content and supporting controls.
-   A consistent level of polish across ordinary and important states.

**Apply to Folio:** give every layer of the interface a clear visual
role. Use typography and spacing to create hierarchy before reaching for
boxes, dividers, colour, or decoration.

### Linear and Vercel --- precision and consistency

Look to these products for:

-   Consistent spacing and component behaviour.
-   Restrained, functional colour.
-   Fine borders and disciplined surface contrast.
-   Clear information hierarchy.
-   A high standard of detail without unnecessary ornament.

**Apply to Folio:** build a coherent visual system. Controls, menus,
toolbars, dialogs, and navigation should feel like parts of the same
product.

### Raycast --- desktop-native interaction

Look to Raycast for:

-   Keyboard-friendly interaction patterns.
-   Focused menus and popovers.
-   Compact, efficient controls.
-   A sense that the interface respects the speed and habits of desktop
    users.

**Apply to Folio:** make interactions direct and predictable. Keyboard
affordances should complement a polished visual interface, not replace
discoverability.

### Important distinction

Do not copy the visual language of existing photo-management
applications. They may be useful for understanding browsing patterns,
metadata hierarchy, and image workflows, but they are **not** the
aesthetic target for Folio.

------------------------------------------------------------------------

## 3. Personality

Folio should be:

  -----------------------------------------------------------------------
  Quality                             What it means
  ----------------------------------- -----------------------------------
  Calm                                The interface does not compete with
                                      the photographs.

  Precise                             Alignment, spacing, sizing, and
                                      behaviour feel deliberate.

  Editorial                           Typography and composition create a
                                      clear visual rhythm.

  Tactile                             Surfaces and controls have subtle,
                                      legible states.

  Confident                           The product has a recognizable
                                      identity without shouting.

  Desktop-native                      It respects desktop conventions,
                                      pointer precision, keyboard use,
                                      and windowed workflows.

  Warm enough                         Minimalism should not become
                                      sterile, cold, or anonymous.
  -----------------------------------------------------------------------

The overall direction sits between a **beautiful creative workspace**
and a **precision-engineered professional tool**. It should lean toward
the workspace: welcoming and visually composed, while retaining the
discipline of a serious desktop application.

------------------------------------------------------------------------

## 4. Visual principles

### 4.1 Photography is the hero

The photographs are the most expressive part of Folio.

-   Give images generous, uninterrupted space.
-   Keep interface chrome visually quiet.
-   Avoid unnecessary frames, badges, captions, and overlays on every
    thumbnail.
-   Use image metadata when it helps the task, not as permanent visual
    clutter.
-   Let the gallery feel like a considered composition rather than a
    wall of generic cards.
-   Preserve the visual integrity of the photographs; do not apply
    decorative treatments that alter their perceived colour or quality.

The interface should frame the photographs, not frame every photograph
individually.

### 4.2 Minimalism with hierarchy

Minimal does not mean empty, vague, or under-designed.

-   Establish hierarchy through typography, spacing, alignment, and
    contrast.
-   Use borders to clarify relationships, not to outline every
    component.
-   Use elevation only when it communicates a real layer or interaction.
-   Avoid turning every region into a rounded card.
-   Keep secondary information available without allowing it to
    dominate.
-   Prefer a small number of well-defined visual levels over many subtly
    different ones.

### 4.3 Typography

Typography should carry much of the interface's personality.

-   Choose a modern, highly legible sans-serif with a distinctive but
    restrained character.
-   Establish a compact, consistent type scale for navigation, controls,
    labels, metadata, and headings.
-   Use weight and colour to establish hierarchy; avoid relying on size
    alone.
-   Keep small text comfortably readable.
-   Use monospaced typography sparingly, where it genuinely helps with
    technical or numeric information.
-   Pay attention to line height, letter spacing, truncation, and
    alignment.

Geist is a possible starting point for exploration, not a mandated
choice. Evaluate typefaces in the actual interface, at realistic desktop
sizes, in both themes.

### 4.4 Colour

The foundation should be neutral and restrained. Photography supplies
most of the colour.

-   Build light and dark themes as equally intentional experiences.
-   Use a small, coherent set of neutral surface levels.
-   Reserve accent colour for meaningful actions, selection, focus, and
    status.
-   Avoid gratuitous gradients, saturated decoration, and excessive use
    of translucent glass.
-   Ensure selected, hovered, focused, disabled, and destructive states
    are unmistakable.
-   Check contrast and legibility in both themes.

Do not finalize colours by choosing attractive hex values in isolation.
Judge them in context, alongside photographs, text, controls, and real
application states.

### 4.5 Surfaces, borders, and depth

-   Prefer subtle differences in surface value over heavy outlines.
-   Use fine borders where they improve separation or structure.
-   Keep shadows restrained and physically plausible.
-   Use elevation to express layering, such as a menu above a
    gallery---not to make every element float.
-   Apply corner radii consistently. Avoid excessive rounding that makes
    a desktop tool feel like a collection of mobile cards.
-   Make the relationship between the application background, sidebar,
    gallery, toolbar, and overlays easy to understand.

### 4.6 Icons and controls

-   Use a coherent icon family with consistent stroke weight and optical
    size.
-   Icons should be recognizable at the sizes where they appear.
-   Avoid mixing unrelated icon styles.
-   Pair unfamiliar icons with labels or clear tooltips.
-   Make hit targets comfortable without making the interface feel
    oversized.
-   Give controls distinct hover, pressed, focused, selected, and
    disabled states.
-   Do not use icons as decoration where text or spacing would be
    clearer.

------------------------------------------------------------------------

## 5. Layout and composition

Folio is a desktop application. Its layout should feel composed at real
desktop dimensions, not like a responsive website enlarged to fill a
window.

### Sidebar

The sidebar is a defining part of the application.

-   It must be collapsible.
-   It should establish a clear hierarchy for navigation and folder
    context.
-   It should feel integrated with the main workspace.
-   Its width, spacing, indentation, and selected states should be
    carefully tuned.
-   Collapsing it should leave a deliberate, balanced content area---not
    an awkward leftover layout.
-   Avoid visual noise and unnecessary decoration in the navigation.

The detailed navigation structure and behaviour belong to the product
requirements; this document governs their visual expression.

### Main gallery

The gallery is the primary visual surface.

-   Use a masonry composition as the preferred direction.
-   Give images enough room to be appreciated.
-   Maintain a consistent, deliberate gutter rhythm.
-   Avoid making every image tile look like a separate card.
-   Keep hover and selection treatments subtle but unmistakable.
-   Make the relationship between the gallery and surrounding
    application chrome feel balanced.
-   Preserve a strong visual rhythm across different image aspect
    ratios.

### Viewer and focused states

When attention moves from browsing to an individual photograph, the
interface should become quieter.

-   Let the image take priority.
-   Keep controls purposeful and easy to find.
-   Avoid persistent overlays that obscure the photograph.
-   Make transitions between browsing and viewing feel coherent.
-   Treat immersive or focused viewing as a first-class visual state,
    not an afterthought.

### Density and responsiveness

-   Optimize for realistic desktop windows and common display sizes.
-   Maintain hierarchy as the window grows or shrinks.
-   Do not solve every narrow-layout problem by shrinking all content.
-   Reflow or simplify where appropriate.
-   Preserve comfortable spacing and legible controls.
-   Avoid layouts that only look good in a single showcase screenshot.

------------------------------------------------------------------------

## 6. Interaction and motion

Interactions should feel direct, responsive, and quietly satisfying.

### Interaction principles

-   Every action should have a clear and timely response.
-   Hover states should be subtle and informative.
-   Selection should be obvious without being loud.
-   Focus states must be visible and intentional.
-   Menus and popovers should appear anchored to the control that opened
    them.
-   Transitions should preserve spatial continuity wherever possible.
-   Avoid surprise movement, gratuitous animation, and effects that slow
    down browsing.

### Motion principles

Motion is useful when it explains a change.

-   Give every animation a cause.
-   Use motion to communicate relationships, continuity, hierarchy, or
    feedback.
-   Prefer short, composed transitions for ordinary interface actions.
-   Use more expressive motion only when it adds meaning.
-   Avoid animating everything simply because animation is possible.
-   Respect reduced-motion preferences.
-   Check motion at real speed, not only in a still screenshot.

The interface should feel responsive before it feels animated.

------------------------------------------------------------------------

## 7. States are part of the design

Do not design only the ideal, fully populated screen.

Every important surface should be considered in its relevant states:

-   Initial and empty states.
-   Loading and thumbnail-generation states.
-   Hover, focus, pressed, and selected states.
-   Disabled and unavailable states.
-   Error and recovery states.
-   Long names, unusual file names, and large quantities of content.
-   Very small and very large images.
-   Different image aspect ratios.
-   Light and dark themes.
-   Narrow and wide application windows.

These states should receive the same design attention as the default
gallery. They are part of the product, not implementation leftovers.

------------------------------------------------------------------------

## 8. Light and dark themes

Both themes are first-class design experiences.

Do not treat dark mode as a simple inversion of light mode.

-   Define semantic surface roles and tune them independently for each
    theme.
-   Check photographs against both backgrounds; the surrounding surface
    can change how an image feels.
-   Preserve hierarchy without relying on colour alone.
-   Tune borders, shadows, muted text, selection, and focus states
    separately.
-   Avoid pure black and pure white as default large surfaces unless
    there is a clear reason.
-   Review every major screen and interaction in both themes.

A design is not finished until both themes feel intentional.

------------------------------------------------------------------------

## 9. What Folio should avoid

The following are anti-goals:

-   Generic shadcn-style visual language used without a distinct point
    of view.
-   A dashboard aesthetic.
-   Excessive rounded cards and floating panels.
-   Gratuitous gradients or glassmorphism.
-   Heavy borders around every region.
-   Too many competing shades of grey.
-   Oversized toolbars and persistent labels that add little value.
-   Decorative metadata on every thumbnail.
-   Unnecessary animation.
-   Inconsistent icon styles or arbitrary spacing.
-   A visual clone of Arc, Craft, Linear, Vercel, or any other
    reference.
-   Copying the aesthetics of existing photo-management applications.

Use references to develop taste and principles. Folio must have its own
identity.

------------------------------------------------------------------------

## 10. Working with Stageshow

Stageshow is a companion craft tool, not Folio's design system and not a
substitute for product design judgement.

Use it to create **high-fidelity representations of Folio**: product
shots, interface vignettes, interaction demonstrations, feature
illustrations, and motion studies. Its emphasis on a real-feeling
product, deliberate framing, purposeful motion, and frame-by-frame
rehearsal is aligned with the level of craft Folio should pursue.

### What Stageshow should help us do

-   Make product demonstrations look like believable views into Folio.
-   Show a small number of meaningful interface details rather than
    compressing an entire application into a tiny mock window.
-   Create stills and animations with intentional composition.
-   Demonstrate interactions through clear sequences of cause and
    effect.
-   Rehearse motion and inspect the result frame by frame.
-   Use realistic window proportions, typography, spacing, icons, and
    interface density.
-   Keep product demonstrations visually consistent with the actual
    Folio interface.

### What Stageshow should not decide

-   Folio's product requirements or information architecture.
-   The actual application layout by itself.
-   The final design system without review.
-   Whether an interaction belongs in the product.
-   The visual identity by blindly applying a generic demo aesthetic.

The real product should be the source of truth. Stageshow demonstrations
should reflect the product---not invent a prettier but inconsistent
version of it.

### A useful Stageshow workflow for Folio

For each demo or visual exploration:

1.  **Choose the purpose.** Decide whether this is a still, an
    interaction demo, a motion study, or a product vignette.
2.  **Choose one idea.** Show one meaningful part of Folio, not the
    whole product at once.
3.  **Set the look.** Use Folio's actual theme, typography, surfaces,
    icons, and visual hierarchy.
4.  **Plan the story.** Define the few beats the viewer needs to
    understand.
5.  **Use realistic content.** Use plausible folder names, image
    thumbnails, metadata, and labels. Keep text sparse but credible.
6.  **Compose the frame.** Give the product room. Crop intentionally.
    Avoid shrinking an entire desktop window into a decorative card.
7.  **Choreograph motion.** Every movement should communicate an action
    or change.
8.  **Rehearse.** Film the result, inspect the contact sheet and
    individual frames, and correct alignment, clipping, timing, jumps,
    and awkward transitions.
9.  **Compare against the real interface.** Ensure the demo has not
    drifted away from Folio's design system.

Start small: one interaction, one product surface, one viewport. Build
quality through iteration rather than attempting a complete product
showcase in one pass.

------------------------------------------------------------------------

## 11. Design review checklist

Use this checklist when reviewing screens, components, prototypes, and
Stageshow output.

### Product identity

-   [ ] Does this feel like Folio rather than a generic desktop app?
-   [ ] Does it combine spatial clarity with visual refinement?
-   [ ] Does it avoid copying any single reference product?

### Hierarchy and composition

-   [ ] Is the primary content immediately clear?
-   [ ] Do typography and spacing establish hierarchy?
-   [ ] Is the layout balanced at realistic window sizes?
-   [ ] Is every visible element necessary?

### Photography

-   [ ] Are photographs the visual centrepiece?
-   [ ] Is image chrome restrained?
-   [ ] Does the gallery have a deliberate rhythm?
-   [ ] Do images look good against the surrounding surfaces?

### Craft

-   [ ] Are alignment, spacing, and sizing consistent?
-   [ ] Are borders, shadows, and radii restrained?
-   [ ] Are icons optically consistent?
-   [ ] Do controls have considered interaction states?

### Themes and states

-   [ ] Has the design been checked in light and dark?
-   [ ] Have empty, loading, error, selected, and focused states been
    considered?
-   [ ] Does the design hold up with realistic and awkward content?

### Motion

-   [ ] Does every animation have a reason?
-   [ ] Is the timing appropriate?
-   [ ] Does motion preserve spatial continuity?
-   [ ] Has it been checked at real speed and with reduced motion in
    mind?

### Stageshow output

-   [ ] Does the demo read as a real product?
-   [ ] Is the idea clear without excessive text?
-   [ ] Is the framing intentional?
-   [ ] Does the motion have a cause?
-   [ ] Have the frames been rehearsed and inspected?
-   [ ] Does the result accurately represent Folio?

------------------------------------------------------------------------

## 12. Final north star

Folio should be the kind of application where the quality is obvious
without being loud.

Its navigation should feel as thoughtfully spatial as Arc. Its
typography and surfaces should feel as refined as Craft. Its
interactions should have the precision of excellent desktop software.
And its gallery should give photographs the space and attention they
deserve.

**Quiet interface. Strong identity. Exceptional craft. Photography
first.**

------------------------------------------------------------------------

## Reference links

These are inspiration sources, not specifications to copy.

-   [Arc](https://arc.net/) --- spatial organization and product
    identity.
-   [Craft](https://www.craft.do/) --- typography, hierarchy, surfaces,
    and refinement.
-   [Linear](https://linear.app/) --- consistency and interface
    precision.
-   [Vercel](https://vercel.com/) --- restrained visual language and
    typography.
-   [Geist](https://vercel.com/geist) --- a type and design-system
    reference to explore.
-   [Raycast](https://raycast.com/) --- desktop interaction patterns and
    compact controls.
-   [Stageshow by Benji Taylor](https://benji.org/stageshow) ---
    high-fidelity faux UI, framing, motion, and rehearsal.
-   [Mobbin](https://mobbin.com/) --- interface reference research.
-   [Layers](https://layers.to/) --- product and interface inspiration.
-   [Kole Jain](https://www.kolejain.com/) --- composition and visual
    personality.

*This document is a living design brief. Update it when Folio's visual
language becomes more concrete, but preserve its central principles:
restraint, clarity, cohesion, and care in the details.*
