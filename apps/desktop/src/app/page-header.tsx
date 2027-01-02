import { Box, Flex, type FlexProps } from "@chakra-ui/react"
import { useLayoutEffect, useRef, useState } from "react"

// Keep keyboard targets clear of wrapped controls and multi-line errors.
export function usePageInset(property: string) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    const root = document.documentElement.style
    const measure = () =>
      root.setProperty(property, `${node.getBoundingClientRect().height}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node, { box: "border-box" })
    return () => {
      observer.disconnect()
      root.removeProperty(property)
    }
  }, [property])
  return ref
}

export function PageHeader({ children, ...props }: FlexProps) {
  const ref = usePageInset("--toolbar-height")
  const [scrolled, setScrolled] = useState(false)
  useLayoutEffect(() => {
    const update = () => setScrolled(document.documentElement.scrollTop > 0)
    update()
    window.addEventListener("scroll", update)
    return () => window.removeEventListener("scroll", update)
  }, [])
  return (
    <Flex
      as="header"
      ref={ref}
      position="sticky"
      top="calc(var(--page-top) + var(--page-y) - var(--chakra-spacing-2))"
      zIndex="2"
      p="2"
      m="-2"
      rounded="md"
      align="center"
      gap="2"
      {...props}
    >
      {children}
      {/* Fade the whole layer. Animating the blur radius over the dots flashes
          dark as the filter approaches zero. */}
      <Box
        aria-hidden
        position="absolute"
        inset="0"
        zIndex="-1"
        rounded="inherit"
        pointerEvents="none"
        background="var(--dlo-dots), color-mix(in srgb, var(--dlo-canvas) 45%, transparent)"
        backdropFilter="blur(24px)"
        opacity={scrolled ? 1 : 0}
        transition="opacity 300ms ease"
        _motionReduce={{ transition: "none" }}
      />
    </Flex>
  )
}
