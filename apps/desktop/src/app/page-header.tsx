import { Flex, type FlexProps } from "@chakra-ui/react"
import { useLayoutEffect, useRef } from "react"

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

export function PageHeader(props: FlexProps) {
  const ref = usePageInset("--toolbar-height")
  return (
    <Flex
      as="header"
      ref={ref}
      position="sticky"
      top="var(--page-top)"
      zIndex="2"
      bg="bg"
      pt="var(--page-y)"
      mt="calc(-1 * var(--page-y))"
      pb="2"
      mb="-2"
      px="2"
      mx="-2"
      roundedBottom="md"
      align="center"
      gap="2"
      {...props}
    />
  )
}
