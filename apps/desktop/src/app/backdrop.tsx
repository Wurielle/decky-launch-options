import { Box, Image } from "@chakra-ui/react"
import { useEffect, useState } from "react"

const duration = 300

// Keep the current art visible while its replacement loads. Each URL owns a
// layer so a quick return can reverse a fade already in progress.
export function Backdrop({ src }: { src?: string }) {
  const [loaded, setLoaded] = useState<string[]>([])
  const [current, setCurrent] = useState<string>()
  const layers = src && !loaded.includes(src) ? [...loaded, src] : loaded

  useEffect(() => {
    if (!src || loaded.includes(src)) setCurrent(src)
  }, [src, loaded])

  useEffect(() => {
    if (loaded.length === 0 || (loaded.length === 1 && loaded[0] === current))
      return
    // Hidden sidebars and reduced motion don't emit transitionend.
    const timer = setTimeout(
      () => setLoaded(current ? [current] : []),
      duration,
    )
    return () => clearTimeout(timer)
  }, [current, loaded])

  return (
    <Box
      position="absolute"
      inset="0"
      isolation="isolate"
      pointerEvents="none"
      aria-hidden
    >
      {layers.map((url) => (
        <Image
          key={url}
          src={url}
          alt=""
          position="absolute"
          inset="0"
          w="full"
          h="full"
          objectFit="cover"
          mixBlendMode="plus-lighter"
          opacity={url === current ? 1 : 0}
          transition={`opacity ${duration}ms ease-in-out`}
          _motionReduce={{ transition: "none" }}
          onLoad={() => {
            if (url === src) setLoaded(layers)
          }}
          onError={() => {
            if (url === src) setCurrent(undefined)
          }}
        />
      ))}
    </Box>
  )
}
