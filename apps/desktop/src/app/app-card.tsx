import {
  chakra,
  Box,
  Flex,
  HStack,
  IconButton,
  Image,
  Text,
} from "@chakra-ui/react"
import { AppWindow, Play, SlidersHorizontal } from "lucide-react"
import { useState } from "react"
import { SiSteam } from "react-icons/si"
import {
  appSourceLabel,
  artworkUrl,
  logoUrl,
  type InstalledGame,
} from "./steam"
import { DesktopTooltip } from "./desktop-tooltip"

export function lastPlayedLabel(timestamp: number, now: number) {
  if (!timestamp) return "Never played"
  const minutes = Math.floor((now / 1000 - timestamp) / 60)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return "Yesterday"
  if (days < 7) return `${days} days ago`
  if (days < 28)
    return days < 14 ? "1 week ago" : `${Math.floor(days / 7)} weeks ago`
  return new Date(timestamp * 1000).toLocaleDateString()
}

const gridFooterHeight = "68px"
// Scale the 230 × 176 reference card, keeping its footer and controls fixed.
const gridArtworkHeight = {
  base: "108px",
  xl: `calc(100cqi * 176 / 230 - ${gridFooterHeight})`,
}

// Reserve 56px on both sides for the 42px badge, its 8px inset and a gap.
const gridLogoMaxWidth = "calc(100% - 112px)"

type ImageState = "loading" | "ready" | "missing"

type CardProps = {
  app: InstalledGame
  count: number
  list: boolean
  disabled: boolean
  runningId?: number
  now: number
  onEdit: () => void
  onRun: () => void
}

export function AppCard({
  app,
  count,
  list,
  disabled,
  runningId,
  now,
  onEdit,
  onRun,
}: CardProps) {
  const [image, setImage] = useState<ImageState>("loading")
  const [logo, setLogo] = useState<ImageState>("loading")
  const src = image === "missing" ? undefined : artworkUrl(app.appId)
  const [overCount, setOverCount] = useState(false)
  const configured = count > 0
  const countHint = configured ? "Launch options set" : "No launch options set"
  const played = lastPlayedLabel(app.lastPlayed, now)
  const hue = app.appId % 360
  const fallback = `linear-gradient(125deg, hsl(${hue} 42% 34%), var(--dlo-control) 85%)`

  return (
    <Flex
      as="article"
      position="relative"
      containerType={list ? undefined : "inline-size"}
      direction={list ? "row" : "column"}
      bg="bg.muted"
      rounded="6px"
      overflow="hidden"
      align={list ? "center" : "stretch"}
      gap={list ? "3" : "0"}
      p={list ? "2" : "0"}
      _hover={{ boxShadow: "0 0 0 1px var(--dlo-accent)" }}
    >
      <Flex
        position="relative"
        align="center"
        justify="center"
        flexShrink="0"
        h={list ? "44px" : gridArtworkHeight}
        w={list ? "84px" : "full"}
        rounded={list ? "sm" : "none"}
        overflow="hidden"
        background={fallback}
        aria-hidden
      >
        {src ? (
          <Image
            src={src}
            alt=""
            w="full"
            h="full"
            objectFit="cover"
            opacity={image === "ready" ? 1 : 0}
            loading="lazy"
            decoding="async"
            onLoad={() => setImage("ready")}
            onError={() => setImage("missing")}
          />
        ) : (
          <AppWindow size={list ? 22 : 36} color="var(--dlo-muted)" />
        )}
        {image === "ready" && !app.shortcutId && logo !== "missing" && (
          <Image
            src={logoUrl(app.appId)}
            alt=""
            position="absolute"
            inset="0"
            m="auto"
            w={list ? "75%" : "60%"}
            maxW={list ? undefined : gridLogoMaxWidth}
            h="60%"
            objectFit="contain"
            pointerEvents="none"
            opacity={logo === "ready" ? 1 : 0}
            loading="lazy"
            decoding="async"
            onLoad={() => setLogo("ready")}
            onError={() => setLogo("missing")}
          />
        )}
      </Flex>
      <Flex
        h={list ? "auto" : gridFooterHeight}
        minW="0"
        flex={list ? "1" : undefined}
        position="relative"
        direction="column"
        justify="center"
        gap="1"
        ps={list ? "0" : "4"}
        pe={list ? "0" : "56px"}
        overflow="hidden"
      >
        {!list && (
          <>
            <Box
              position="absolute"
              insetX="0"
              top="0"
              h={gridArtworkHeight}
              background={
                image === "ready" ? `center / cover url("${src}")` : fallback
              }
              filter="blur(11px)"
              transform={image === "ready" ? "scaleY(-1)" : undefined}
            />
            <Box
              position="absolute"
              inset="0"
              borderTop="1px solid var(--dlo-border)"
              background="radial-gradient(circle at .5px .5px, #0000001f .55px, transparent .6px) 0 0 / 2px 2px, var(--dlo-reflection)"
            />
          </>
        )}
        <Text
          position="relative"
          truncate
          fontSize="md"
          lineHeight="24px"
          fontWeight="semibold"
          letterSpacing="-0.3px"
        >
          {app.name}
        </Text>
        <HStack
          position="relative"
          fontSize="xs"
          color="fg.muted"
          lineHeight="16px"
          gap="1.5"
        >
          {!app.shortcutId && (
            <SiSteam size={14} aria-hidden style={{ flexShrink: 0 }} />
          )}
          <Text color="fg" truncate>
            {appSourceLabel(app)} · {played}
          </Text>
        </HStack>
      </Flex>
      <DesktopTooltip
        label={overCount ? countHint : `${app.name} · App ID ${app.appId}`}
      >
        <chakra.button
          type="button"
          aria-label={`Edit launch options for ${app.name}`}
          disabled={disabled}
          onClick={onEdit}
          position="absolute"
          inset="0"
          w="full"
          h="full"
          cursor={disabled ? "default" : "pointer"}
          data-app-id={app.appId}
          borderRadius="6px"
        >
          <HStack
            onPointerEnter={() => setOverCount(true)}
            onPointerLeave={() => setOverCount(false)}
            as="span"
            position="absolute"
            top={list ? "50%" : "8px"}
            right={list ? "54px" : "8px"}
            transform={list ? "translateY(-50%)" : undefined}
            h="24px"
            minW="42px"
            justify="center"
            rounded="6px"
            gap="1"
            borderWidth="1px"
            color={configured ? "brand.emphasis" : "fg.muted"}
            borderColor="border"
            bg="bg.indicator"
            backdropFilter="blur(6px)"
            fontSize="xs"
            fontWeight="semibold"
          >
            <SlidersHorizontal size={13} />
            {count}
          </HStack>
        </chakra.button>
      </DesktopTooltip>
      <DesktopTooltip label={`Run ${app.name}`}>
        <IconButton
          aria-label={`Run ${app.name}`}
          position={list ? "relative" : "absolute"}
          right={list ? undefined : "12px"}
          bottom={list ? undefined : "18px"}
          ms={list ? "52px" : undefined}
          flexShrink="0"
          size="xs"
          rounded="6px"
          variant="outline"
          disabled={disabled || runningId !== undefined}
          loading={runningId === app.appId}
          onClick={onRun}
        >
          <Play fill="currentColor" strokeWidth={0} />
        </IconButton>
      </DesktopTooltip>
    </Flex>
  )
}
