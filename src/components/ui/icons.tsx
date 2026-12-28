/** Rosco's UI icon set (v1 Studio Instrument): IBM Carbon Icons (Apache 2.0),
 *  expanded-stroke 32px pixel-grid geometry engineered by IBM alongside IBM Plex
 *  Sans & IBM Plex Mono for crisp, architectural legibility at 14px and 16px.
 *
 *  A tiny set of CSS-layout-specific glyphs without direct Carbon twins fall back
 *  to Lucide (ISC) forced to `strokeLinecap="square"` + `strokeLinejoin="miter"`
 *  at `1.5` stroke so every glyph shares one unified square-cut grammar.
 *
 *  Every icon is re-exported under the exact name the app already uses, defaulting
 *  to 16px (`size="button"`) or 14px (`size="rail"`). */

import type { ComponentType, SVGProps } from 'react'
import {
  Activity,
  Add,
  AddAlt,
  AlignHorizontalCenter,
  AlignHorizontalLeft,
  AlignHorizontalRight,
  AlignVerticalBottom,
  AlignVerticalCenter,
  AlignVerticalTop,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Asleep,
  Attachment,
  BareMetalServer,
  Book,
  Bot,
  Building,
  Bullhorn,
  Calendar,
  CaretDown,
  CaretRight,
  Chat,
  Checkmark,
  ChevronLeft,
  ChevronSort,
  Close,
  Code,
  CollapseAll,
  ColorPalette,
  ColorSwitch,
  Copy,
  Crop,
  Cube,
  DiamondOutline,
  Document,
  DocumentBlank,
  Download,
  Edit,
  Email,
  Flag,
  Flow,
  Folder,
  FolderAdd,
  Globe,
  Grid,
  Help,
  Hourglass,
  Image,
  Launch,
  Layers,
  Link,
  ListBulleted,
  ListNumbered,
  Locked,
  Logout,
  MachineLearningModel,
  Maximize,
  Menu,
  Notification,
  Opacity,
  OpenPanelLeft,
  OpenPanelRight,
  OverflowMenuHorizontal,
  Password,
  Paste,
  PlayFilledAlt,
  Plug,
  Purchase,
  Radio,
  ReflectHorizontal,
  ReflectVertical,
  Renew,
  Rocket,
  Ruler,
  RulerAlt,
  Screen,
  Search,
  Security,
  SelectWindow,
  Settings,
  SettingsAdjust,
  Share,
  SidePanelClose,
  SidePanelOpen,
  Star,
  Subtract,
  Sun,
  Template,
  TextAlignCenter,
  TextAlignJustify,
  TextAlignLeft,
  TextAlignRight,
  TextBold,
  TextItalic,
  TextStrikethrough,
  TextUnderline,
  TextWrap,
  Time,
  Timer,
  TouchInteraction,
  TrashCan,
  Undo,
  Unlink,
  Unlocked,
  Upload,
  User,
  UserMultiple,
  View,
  ViewOff,
  WarningAlt,
  WorkflowAutomation,
  ZoomIn,
  type CarbonIconType,
} from '@carbon/icons-react'
import {
  AlignHorizontalSpaceAround,
  AlignVerticalSpaceAround,
  Angle,
  Component as LucideComponent,
  GapHorizontal,
  GapVertical,
  Hand,
  PenTool,
  Space,
  SquareDashed,
} from 'lucide-react'

type SvgProps = Omit<SVGProps<SVGSVGElement>, 'ref'>

/** Unified architectural stroke weight for the handful of stroke-based fallback glyphs. */
export const ICON_STROKE = 1.5

/** Named optical sizes: 14px in rails/menus/inspector, 16px inside buttons. */
export const ICON_SIZE = { rail: 14, button: 16 } as const

export type IconSize = keyof typeof ICON_SIZE | number

export type IconProps = SvgProps & { size?: IconSize }

function px(size: IconSize = 'button') {
  return typeof size === 'number' ? size : ICON_SIZE[size]
}

function sized({ size, style, ...props }: IconProps): SvgProps {
  const side = px(size)
  return {
    width: side,
    height: side,
    style: size === undefined ? style : { width: side, height: side, ...style },
    ...props,
  }
}

function carbon(Base: CarbonIconType) {
  return function Icon({ size, style, width, height, ...props }: IconProps) {
    const side = size !== undefined ? px(size) : width !== undefined ? Number(width) : ICON_SIZE.button
    const inlineSize = size !== undefined ? { width: side, height: side, ...style } : style
    return (
      <Base
        size={Number.isFinite(side) ? side : ICON_SIZE.button}
        width={width}
        height={height}
        style={inlineSize}
        aria-hidden
        {...props}
      />
    )
  }
}

function sharpStroke(Base: ComponentType<SvgProps>) {
  return function Icon(props: IconProps) {
    return (
      <Base strokeWidth={ICON_STROKE} strokeLinecap="square" strokeLinejoin="miter" aria-hidden {...sized(props)} />
    )
  }
}

export const BoldIcon = carbon(TextBold)
export const ItalicIcon = carbon(TextItalic)
export const UnderlineIcon = carbon(TextUnderline)
export const StrikethroughIcon = carbon(TextStrikethrough)
export const BulletListIcon = carbon(ListBulleted)
export const OrderedListIcon = carbon(ListNumbered)

export const XIcon = carbon(Close)
export const StarIcon = carbon(Star)
export const ArrowDownIcon = carbon(ArrowDown)
export const HorizontalPaddingIcon = sharpStroke(AlignHorizontalSpaceAround)
export const VerticalPaddingIcon = sharpStroke(AlignVerticalSpaceAround)
/** the space between columns (`column-gap`) */
export const ColumnGapIcon = sharpStroke(GapHorizontal)
/** the space between rows (`row-gap`) */
export const RowGapIcon = sharpStroke(GapVertical)
export const WrapTextIcon = carbon(TextWrap)
export const SquareDashedIcon = sharpStroke(SquareDashed)
export const MoreHorizontalIcon = carbon(OverflowMenuHorizontal)
export const ShareIcon = carbon(Share)
export const CopyIcon = carbon(Copy)
export const ClipboardIcon = carbon(Paste)
export const TrashIcon = carbon(TrashCan)
export const CheckIcon = carbon(Checkmark)
/** Ableton Live 12/13 signature micro-filled disclosure triangles */
export const ChevronRightIcon = carbon(CaretRight)
export const ChevronDownIcon = carbon(CaretDown)
export const ChevronsUpDownIcon = carbon(ChevronSort)
export const AlignStartVerticalIcon = carbon(AlignVerticalTop)
export const AlignCenterVerticalIcon = carbon(AlignVerticalCenter)
export const AlignEndVerticalIcon = carbon(AlignVerticalBottom)
export const AlignStartHorizontalIcon = carbon(AlignHorizontalLeft)
export const AlignCenterHorizontalIcon = carbon(AlignHorizontalCenter)
export const AlignEndHorizontalIcon = carbon(AlignHorizontalRight)
export const FlipHorizontal2Icon = carbon(ReflectHorizontal)
export const FlipVertical2Icon = carbon(ReflectVertical)
export const RotationIcon = sharpStroke(Angle)
export const DropletIcon = carbon(Opacity)

/** Stroke width as three crisp square-cut rules, thin to thick. */
export function StrokeWidthIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="square" aria-hidden {...sized(props)}>
      <path d="M4 6h16" strokeWidth={ICON_STROKE} />
      <path d="M4 12h16" strokeWidth={ICON_STROKE * 1.8} />
      <path d="M4 18h16" strokeWidth={ICON_STROKE * 2.6} />
    </svg>
  )
}

/** Straight-cut `{ }` braces for Design Tokens. */
export function BracesIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <path d="M8.5 3.5H6.5V10L4.5 12L6.5 14V20.5H8.5" />
      <path d="M15.5 3.5H17.5V10L19.5 12L17.5 14V20.5H15.5" />
    </svg>
  )
}
export const PaletteIcon = carbon(ColorPalette)
export const BlendIcon = carbon(ColorSwitch)
export const RulerIcon = carbon(Ruler)
/** Architectural serifless `T` for text size and text tools/layers. */
export function TextIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <path d="M4.5 4.5H19.5" />
      <path d="M12 4.5V19.5" />
      <path d="M8.5 19.5H15.5" />
    </svg>
  )
}
export const TextSizeIcon = TextIcon
export const SpaceIcon = sharpStroke(Space)

/** Corner radius as one crisp square-capped corner arc. */
export function RadiusIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <path d="M5 19v-7a7 7 0 0 1 7-7h7" />
    </svg>
  )
}

export const AlignLeftIcon = carbon(TextAlignLeft)
export const AlignCenterIcon = carbon(TextAlignCenter)
export const AlignRightIcon = carbon(TextAlignRight)
export const AlignJustifyIcon = carbon(TextAlignJustify)
export const LinkIcon = carbon(Link)
export const UnlinkIcon = carbon(Unlink)

/** Open-source GitHub outline mark aligned to crisp square-cut stroke grammar. */
export function GithubIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
      <path d="M9 18c-4.51 2-5-2-7-2" />
    </svg>
  )
}

export const SyncIcon = carbon(Renew)
export const ImportIcon = carbon(Download)
export const ExportIcon = carbon(Launch)
export const PulseIcon = carbon(Activity)
export const BellIcon = carbon(Notification)
/** Crisp 4-point geometric precision star for AI/Agents. */
export function SparkIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <polygon
        points="12,2.5 14.4,9.6 21.5,12 14.4,14.4 12,21.5 9.6,14.4 2.5,12 9.6,9.6"
        fill="currentColor"
        fillOpacity="0.14"
      />
    </svg>
  )
}
export const SearchIcon = carbon(Search)
export const PlusIcon = carbon(Add)
export const CollapseAllIcon = carbon(CollapseAll)
export const PanelLeftIcon = carbon(OpenPanelLeft)
export const PanelCollapseIcon = carbon(SidePanelClose)
export const PanelExpandIcon = carbon(SidePanelOpen)
export const PanelCollapseRightIcon = carbon(OpenPanelRight)
export const PanelsFloatingIcon = carbon(SelectWindow)
export const PanelsDockedIcon = carbon(OpenPanelLeft)
export const LayersIcon = carbon(Layers)
/** Architectural `#` artboard/frame crosshatch (straight corners, 1.5px). */
export function FrameIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <path d="M6.5 2.5V21.5M17.5 2.5V21.5M2.5 6.5H21.5M2.5 17.5H21.5" />
    </svg>
  )
}
export const PageIcon = carbon(DocumentBlank)
export const PdfIcon = carbon(Document)
/** Pure straight-corner rectangle for the Rectangle tool and DOM block layers. */
export function BoxIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <rect x="3.5" y="3.5" width="17" height="17" />
    </svg>
  )
}
export const ImageIcon = carbon(Image)
export const VectorIcon = sharpStroke(PenTool)
export const PlayIcon = carbon(PlayFilledAlt)
export const ArrowUpIcon = carbon(ArrowUp)
export const ArrowLeftIcon = carbon(ArrowLeft)
export const ArrowRightIcon = carbon(ArrowRight)
export const ChevronLeftIcon = carbon(ChevronLeft)
export const GridIcon = carbon(Grid)
export const ListIcon = carbon(Menu)
export const UserIcon = carbon(User)
export const UsersIcon = carbon(UserMultiple)
export const BotIcon = carbon(Bot)
export const ClockIcon = carbon(Time)
export const DelayIcon = carbon(Hourglass)
export const DurationIcon = carbon(Timer)
export const GearIcon = carbon(Settings)
export const ShieldIcon = carbon(Security)
export const HelpIcon = carbon(Help)
export const KeyIcon = carbon(Password)
export const LogOutIcon = carbon(Logout)
export const AttachmentIcon = carbon(Attachment)
export const BrainIcon = carbon(MachineLearningModel)
export const BuildingIcon = carbon(Building)
export const CreditCardIcon = carbon(Purchase)
export const LockIcon = carbon(Locked)
export const LockOpenIcon = carbon(Unlocked)
export const DesktopIcon = carbon(Screen)
export const DownloadIcon = carbon(Download)
export const PuzzleIcon = carbon(Plug)
export const SunIcon = carbon(Sun)
export const MoonIcon = carbon(Asleep)

/* the editor chrome's own glyphs */
export const FolderIcon = carbon(Folder)
export const BookOpenIcon = carbon(Book)
export const SlidersIcon = carbon(SettingsAdjust)
export const ScalingIcon = carbon(Maximize)
/** Crisp architectural selection pointer arrow. */
export function PointerIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      {...sized(props)}
    >
      <polygon points="4.5,3.5 11.5,20 14,13.5 20.5,11" fill="currentColor" fillOpacity="0.14" />
    </svg>
  )
}
export const HandIcon = sharpStroke(Hand)
export const ZoomInIcon = carbon(ZoomIn)
export const CursorIcon = PointerIcon
export const CommentIcon = carbon(Chat)
export const CodeIcon = carbon(Code)
export const EditIcon = carbon(Edit)
export const EyeIcon = carbon(View)
export const EyeClosedIcon = carbon(ViewOff)
/** Crisp solid-stroke geometric ellipse/circle for the Circle tool. */
export function CircleIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON_STROKE} aria-hidden {...sized(props)}>
      <circle cx="12" cy="12" r="8.5" />
    </svg>
  )
}
export const AlertIcon = carbon(WarningAlt)
export const WebIcon = carbon(Globe)
export const RadioTowerIcon = carbon(Radio)
export const MinusIcon = carbon(Subtract)
export const ShareUpIcon = carbon(Share)

/* home, automation & components */
export const FolderPlusIcon = carbon(FolderAdd)
export const WorkflowIcon = carbon(WorkflowAutomation)
export const ServerIcon = carbon(BareMetalServer)
export const BlocksIcon = carbon(Cube)
export const ComponentIcon = sharpStroke(LucideComponent)
export const MegaphoneIcon = carbon(Bullhorn)
export const InstanceIcon = carbon(DiamondOutline)
export const CirclePlusIcon = carbon(AddAlt)
export const UploadIcon = carbon(Upload)
export const CalendarIcon = carbon(Calendar)
export const HistoryIcon = carbon(Undo)
export const PrototypeIcon = carbon(TouchInteraction)
export const EditModeIcon = carbon(RulerAlt)
export const PrototypeModeIcon = carbon(Flow)
export const FlowStartIcon = carbon(Flag)
export const HotspotIcon = carbon(SelectWindow)
export const MessageSquareIcon = carbon(Chat)
export const LayoutTemplateIcon = carbon(Template)
export const CropIcon = carbon(Crop)

/* plan & upgrade surfaces */
export const RocketIcon = carbon(Rocket)
export const MailIcon = carbon(Email)
