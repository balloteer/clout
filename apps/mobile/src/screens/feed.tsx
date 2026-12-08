import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import { useApp } from '../lib/store'
import { imageSource, type Post } from '../lib/data'
import { filterFeedPosts, orderFeedPosts, provenFeedPostIds, type FeedFilter } from '../lib/catalog'
import { colors as c } from '../lib/theme'
import { Avatar, Icon, Txt, type IconName } from '../components/ui'
import { FeedVideo, type PlaybackStatus } from '../components/feed-video'
import { PostPager, type PostPagerHandle } from '../components/post-pager'
import { feedHoldRegion } from '../lib/feed-gestures'
import {
  compactRemaining,
  formatPercentBps,
  normalizedPredictionPhase,
  type PredictionView,
} from '../lib/predictions'

// Seeker's 1200 × 2670 portrait panel. Each swipe advances one full video.
const SEEKER_ASPECT = 1200 / 2670
const MODULE_STARTED_AT = Date.now()
const ignorePlaybackStatus = (_status: PlaybackStatus) => {}

type FeedProps = {
  onBack: (post: Post) => void
  onComments: (post: Post) => void
  onCall: (prediction: PredictionView) => void
  initialPost?: Post
  activePostId?: string
  onPostChange: (id: string) => void
  filter: FeedFilter
  onFilterChange: (filter: FeedFilter) => void
  topInset?: number
  bottomInset?: number
  immersive?: boolean
  obscured?: boolean
  orderToken: string
  refreshing?: boolean
}
export function Feed({
  onBack,
  onComments,
  onCall,
  initialPost,
  activePostId,
  onPostChange,
  filter,
  onFilterChange,
  topInset = 0,
  bottomInset = 0,
  immersive = false,
  obscured = false,
  orderToken,
  refreshing = false,
}: FeedProps) {
  const { posts, following, predictions } = useApp()
  const { fontScale } = useWindowDimensions()
  const feedPosts = useMemo(
    () =>
      orderFeedPosts(posts, {
        seed: orderToken,
        predictionPostIds: Object.keys(predictions),
        preferredPostIds: provenFeedPostIds,
        pinnedPost: initialPost
          ? (posts.find((post) => post.id === initialPost.id) ?? initialPost)
          : undefined,
      }),
    [initialPost, orderToken, posts, predictions],
  )
  const list = filterFeedPosts(feedPosts, filter, following, Object.keys(predictions))
  const [muted, setMuted] = useState(false)
  const [area, setArea] = useState({ width: 0, height: 0 })
  const [detailsPost, setDetailsPost] = useState<Post | null>(null)
  const pager = useRef<PostPagerHandle>(null)
  const lastScrolledId = useRef(activePostId)
  const lastScrolledIndex = useRef<number | undefined>(undefined)
  const frameWidth = Math.min(area.width, area.height * SEEKER_ASPECT, 470)
  const frameHeight = frameWidth / SEEKER_ASPECT
  const frameOffset = (area.height - frameHeight) / 2
  const top = Math.max(0, topInset - frameOffset)
  const bottom = Math.max(0, bottomInset - frameOffset)
  const index = Math.max(
    0,
    list.findIndex((p) => p.id === activePostId),
  )
  const currentId = list[index]?.id
  const separateTabs = immersive && (frameWidth < 360 || fontScale > 1.2)
  const feedObscured = obscured || refreshing
  useEffect(() => {
    if (currentId && !list.some((post) => post.id === activePostId)) onPostChange(currentId)
  }, [activePostId, currentId, list, onPostChange])
  useEffect(() => {
    if (frameHeight > 0 && (currentId !== lastScrolledId.current || index !== lastScrolledIndex.current)) {
      pager.current?.scrollToOffset({ offset: index * frameHeight, animated: false })
      lastScrolledId.current = currentId
      lastScrolledIndex.current = index
    }
  }, [currentId, index, frameHeight])
  function selectPage(offset: number) {
    const nextIndex = Math.max(0, Math.min(list.length - 1, Math.round(offset / frameHeight)))
    const id = list[nextIndex]?.id
    if (id) lastScrolledIndex.current = nextIndex
    if (id && id !== lastScrolledId.current) {
      setDetailsPost(null)
      lastScrolledId.current = id
      onPostChange(id)
    }
  }
  return (
    <View
      style={s.root}
      onLayout={({ nativeEvent: { layout } }) => {
        setArea((previous) =>
          previous.width === layout.width && previous.height === layout.height
            ? previous
            : { width: layout.width, height: layout.height },
        )
      }}
    >
      {frameWidth > 0 && (
        <View
          testID="seeker-video-frame"
          style={[s.stage, { width: frameWidth, height: frameHeight }, immersive && { borderRadius: 0 }]}
        >
          {list.length ? (
            <PostPager
              listRef={pager}
              key={`${filter}:${frameHeight}:${orderToken}`}
              testID="vertical-video-feed"
              data={list}
              keyExtractor={(post) => post.id}
              extraData={`${currentId}:${muted}:${feedObscured}`}
              horizontal={false}
              pagingEnabled
              snapToInterval={Platform.OS === 'web' ? frameHeight : undefined}
              snapToAlignment={Platform.OS === 'web' ? 'start' : undefined}
              decelerationRate={Platform.OS === 'web' ? 'fast' : 'normal'}
              disableIntervalMomentum={Platform.OS === 'web'}
              bounces={false}
              showsVerticalScrollIndicator={false}
              initialScrollIndex={index}
              initialNumToRender={2}
              maxToRenderPerBatch={3}
              windowSize={3}
              removeClippedSubviews={false}
              getItemLayout={(_, itemIndex) => ({
                length: frameHeight,
                offset: frameHeight * itemIndex,
                index: itemIndex,
              })}
              scrollEventThrottle={32}
              onPageSettled={selectPage}
              renderItem={({ item, index: itemIndex }) => (
                <PostPage
                  post={item}
                  active={item.id === currentId}
                  preload={itemIndex === index + 1}
                  width={frameWidth}
                  height={frameHeight}
                  muted={muted}
                  obscured={feedObscured}
                  onShowDetails={() => setDetailsPost(item)}
                />
              )}
            />
          ) : (
            <View style={s.noFollowing}>
              <Icon name={filter === 'markets' ? 'eye-outline' : 'people-outline'} size={44} color={c.pink} />
              <Txt display style={{ fontSize: 24, lineHeight: 30, textAlign: 'center' }}>
                {filter === 'markets' ? 'No markets yet.' : 'Find your people.'}
              </Txt>
              <Txt style={{ color: c.muted, textAlign: 'center' }}>
                {filter === 'markets'
                  ? 'Posts appear here after their creators launch a market.'
                  : 'Follow a creator in Discover to see their posts here.'}
              </Txt>
            </View>
          )}
          {list[index] && (
            <PostOverlay
              post={list[index]}
              width={frameWidth}
              bottom={bottom}
              onBack={onBack}
              onComments={onComments}
              prediction={predictions[list[index].id]}
              onCall={onCall}
            />
          )}
          <View
            style={[
              s.tabs,
              {
                top: top + (separateTabs ? 52 : 4),
                left: separateTabs ? 12 : immersive ? Math.max(12, 72 - (area.width - frameWidth) / 2) : 16,
              },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flex: 1 }}
              contentContainerStyle={s.tabList}
            >
              {(['for-you', 'following', 'markets'] as const).map((item) => (
                <Pressable
                  key={item}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: filter === item }}
                  aria-selected={filter === item}
                  onPress={() => {
                    setDetailsPost(null)
                    onFilterChange(item)
                  }}
                  style={s.tab}
                >
                  <Txt numberOfLines={1} style={[s.tabText, filter === item && { color: c.cream }]}>
                    {item === 'for-you' ? 'For you' : item === 'following' ? 'Following' : 'Markets'}
                  </Txt>
                  {filter === item && <View style={s.tabUnderline} />}
                </Pressable>
              ))}
            </ScrollView>
            {!!list.length && !separateTabs && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
                style={s.sound}
                onPress={() => setMuted((m) => !m)}
              >
                <Icon name={muted ? 'volume-mute-outline' : 'volume-high-outline'} size={21} />
              </Pressable>
            )}
          </View>
          {!!list.length && separateTabs && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={muted ? 'Unmute video' : 'Mute video'}
              style={[s.sound, { position: 'absolute', top: top + 4, right: 12 }]}
              onPress={() => setMuted((m) => !m)}
            >
              <Icon name={muted ? 'volume-mute-outline' : 'volume-high-outline'} size={21} />
            </Pressable>
          )}
          {detailsPost && (
            <PostDetailsOverlay
              post={detailsPost}
              onClose={() => setDetailsPost(null)}
              onPost={(post) => {
                setDetailsPost(null)
                onPostChange(post.id)
              }}
            />
          )}
        </View>
      )}
      {refreshing && (
        <View
          accessibilityLabel="Refreshing feed"
          accessibilityLiveRegion="polite"
          accessibilityRole="progressbar"
          style={s.refreshing}
          testID="feed-refreshing"
        >
          <ActivityIndicator color={c.lime} size="large" />
          <Txt style={s.refreshingText}>Finding a fresh feed…</Txt>
        </View>
      )}
    </View>
  )
}

function PostPage({
  post,
  active,
  preload,
  width,
  height,
  muted,
  obscured,
  onShowDetails,
}: {
  post: Post
  active: boolean
  preload: boolean
  width: number
  height: number
  muted: boolean
  obscured: boolean
  onShowDetails: () => void
}) {
  const [paused, setPaused] = useState(false)
  const [speeding, setSpeeding] = useState(false)
  const [status, setStatus] = useState<PlaybackStatus>('loading')
  const [retry, setRetry] = useState(0)
  const playRequest = useRef<(() => void) | null>(null)
  const longPressed = useRef(false)
  const fastPlayback = speeding && active && !obscured
  return (
    <View
      testID={`video-page-${post.id}`}
      accessibilityElementsHidden={!active}
      aria-hidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      style={{ width, height, overflow: 'hidden' }}
    >
      <Image
        source={imageSource(post.poster)}
        style={StyleSheet.absoluteFill}
        resizeMode={post.videoFit ?? 'cover'}
      />
      {(active || preload) && (
        <FeedVideo
          key={`${post.id}:${retry}`}
          source={post.video}
          muted={active ? muted : true}
          paused={!active || paused || obscured}
          playbackRate={fastPlayback ? 2 : 1}
          fit={post.videoFit}
          onStatus={active ? setStatus : ignorePlaybackStatus}
          playRequestRef={playRequest}
        />
      )}
      <Pressable
        accessible={active}
        accessibilityRole="button"
        accessibilityLabel={
          status === 'error'
            ? `Retry video. ${post.creator}. ${post.caption}`
            : status === 'autoplayBlocked'
              ? `Play video with sound. ${post.creator}. ${post.caption}`
              : paused
                ? `Play video. ${post.creator}. ${post.caption}`
                : `Pause video. ${post.creator}. ${post.caption}`
        }
        accessibilityHint="Tap to pause or play. Hold either side for 2x speed. Hold the center for post details."
        delayLongPress={280}
        onPressIn={() => {
          longPressed.current = false
        }}
        onLongPress={({ nativeEvent }) => {
          if (!active || obscured || paused || status !== 'readyToPlay') return
          longPressed.current = true
          const region = feedHoldRegion(nativeEvent.locationX, width)
          if (region === 'details') onShowDetails()
          else setSpeeding(true)
        }}
        onPressOut={() => {
          setSpeeding(false)
        }}
        onPress={() => {
          if (longPressed.current) {
            longPressed.current = false
            return
          }
          if (status === 'autoplayBlocked') {
            playRequest.current?.()
          } else if (status === 'error') {
            setStatus('loading')
            setPaused(false)
            setRetry((attempt) => attempt + 1)
          } else setPaused((p) => !p)
        }}
        style={StyleSheet.absoluteFill}
      />
      {fastPlayback && (
        <View pointerEvents="none" style={s.speedBadge}>
          <Icon name="play-forward" size={15} color={c.ink} />
          <Txt style={s.speedBadgeText}>2× speed</Txt>
        </View>
      )}
      <LinearGradient
        colors={['rgba(21,18,28,.62)', 'transparent', 'transparent', 'rgba(21,18,28,.66)']}
        locations={[0, 0.18, 0.76, 1]}
        style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]}
      />
      {active && (paused || status === 'loading' || status === 'error' || status === 'autoplayBlocked') && (
        <View pointerEvents="none" style={s.play}>
          <View style={s.playCircle}>
            <Icon
              name={
                status === 'error'
                  ? 'cloud-offline-outline'
                  : status === 'loading'
                    ? 'ellipsis-horizontal'
                    : 'play'
              }
              size={29}
            />
          </View>
          {status === 'error' && <Txt style={{ marginTop: 10, fontWeight: '700' }}>Tap to retry</Txt>}
          {status === 'autoplayBlocked' && (
            <Txt style={{ marginTop: 10, fontWeight: '700' }}>Tap to play with sound</Txt>
          )}
        </View>
      )}
    </View>
  )
}

function PostDetailsOverlay({
  post,
  onClose,
  onPost,
}: {
  post: Post
  onClose: () => void
  onPost: (post: Post) => void
}) {
  const { following, posts, toggleFollow, notify } = useApp()
  const [profileOpen, setProfileOpen] = useState(false)
  const creatorPosts = posts.filter((item) => item.creator === post.creator)
  const creatorLikes = creatorPosts.reduce((total, item) => total + item.likes, 0)
  const followsCreator = following.includes(post.creator)
  return (
    <View accessibilityViewIsModal style={s.detailsOverlay}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close post details"
        onPress={onClose}
        style={StyleSheet.absoluteFill}
      />
      <Pressable accessibilityRole="none" onPress={() => {}} style={s.detailsCard}>
        {profileOpen ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to post details"
              onPress={() => setProfileOpen(false)}
              style={s.detailsBack}
            >
              <Icon name="arrow-back" size={18} />
              <Txt style={s.detailsBackText}>Post details</Txt>
            </Pressable>
            <View style={s.profileHero}>
              <Avatar letter={post.avatar} color={post.color} size={62} />
              <Txt style={s.profileName}>{post.creator}</Txt>
              <Txt style={s.profileTag}>{post.tag} creator</Txt>
            </View>
            <View style={s.profileStats}>
              <ProfileStat value={`${creatorPosts.length}`} label="Posts" />
              <ProfileStat value={formatCount(creatorLikes)} label="Likes" />
              <ProfileStat
                value={formatCount(creatorPosts.reduce((total, item) => total + item.backers, 0))}
                label="Backers"
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${followsCreator ? 'Unfollow' : 'Follow'} ${post.creator}`}
              onPress={() => toggleFollow(post.creator)}
              style={[s.profileFollow, followsCreator && s.profileFollowing]}
            >
              <Txt style={[s.profileFollowText, followsCreator && { color: c.cream }]}>
                {followsCreator ? 'Following' : 'Follow'}
              </Txt>
            </Pressable>
            <View style={s.profileGrid}>
              {creatorPosts.slice(0, 3).map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Watch ${item.caption}`}
                  onPress={() => onPost(item)}
                  style={s.profilePost}
                >
                  <Image
                    source={imageSource(item.poster)}
                    resizeMode="cover"
                    style={StyleSheet.absoluteFill}
                  />
                </Pressable>
              ))}
            </View>
          </>
        ) : (
          <>
            <Txt style={s.detailsTitle}>Post details</Txt>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${post.creator} profile`}
              onPress={() => setProfileOpen(true)}
              style={s.detailsCreator}
            >
              <Avatar letter={post.avatar} color={post.color} size={42} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt numberOfLines={1} style={s.detailsCreatorName}>
                  {post.creator}
                </Txt>
                <Txt numberOfLines={1} style={s.detailsSource}>
                  View creator profile
                </Txt>
              </View>
              <Icon name="chevron-forward" size={19} color={c.muted} />
            </Pressable>
            <ScrollView style={s.detailsScroll} showsVerticalScrollIndicator={false}>
              <Txt style={s.detailsCaption}>{post.caption}</Txt>
              <View style={s.detailsRows}>
                <DetailRow
                  icon="calendar-outline"
                  label="Posted"
                  value={formatPostedDate(post.source?.publishedAt)}
                />
                <DetailRow
                  icon="musical-notes"
                  label="Audio"
                  value={post.sample ? 'Licensed sample audio' : 'Original audio'}
                />
                <DetailRow
                  icon="globe-outline"
                  label="Source"
                  value={
                    post.source ? `${sourcePlatform(post.source.url)} · @${post.source.handle}` : 'Clout'
                  }
                />
                <DetailRow icon="pricetag-outline" label="Category" value={post.tag} />
                <DetailRow icon="time-outline" label="Duration" value={post.duration} />
              </View>
              <View style={s.detailsEngagement}>
                <ProfileStat value={post.views} label="Views" />
                <ProfileStat value={formatCount(post.likes)} label="Likes" />
                <ProfileStat value={formatCount(post.comments)} label="Comments" />
              </View>
              {post.source && (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={`Open original post by ${post.source.handle}`}
                  onPress={() =>
                    void Linking.openURL(post.source!.url).catch(() =>
                      notify('Could not open the original post.'),
                    )
                  }
                  style={s.detailsOriginal}
                >
                  <Icon name="open-outline" size={17} color={c.ink} />
                  <Txt style={s.detailsOriginalText}>Open original post</Txt>
                </Pressable>
              )}
            </ScrollView>
          </>
        )}
      </Pressable>
    </View>
  )
}

function DetailRow({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <View style={s.detailsRow}>
      <Icon name={icon} size={17} color={c.muted} />
      <Txt style={s.detailsRowLabel}>{label}</Txt>
      <Txt numberOfLines={2} style={s.detailsRowValue}>
        {value}
      </Txt>
    </View>
  )
}

function ProfileStat({ value, label }: { value: string; label: string }) {
  return (
    <View style={s.profileStat}>
      <Txt style={s.profileStatValue}>{value}</Txt>
      <Txt style={s.profileStatLabel}>{label}</Txt>
    </View>
  )
}

function formatPostedDate(value?: string) {
  if (!value) return 'Clout preview'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function PostOverlay({
  post,
  width,
  bottom,
  onBack,
  onComments,
  prediction,
  onCall,
}: {
  post: Post
  width: number
  bottom: number
  onBack: (post: Post) => void
  onComments: (post: Post) => void
  prediction?: PredictionView
  onCall: (prediction: PredictionView) => void
}) {
  const { liked, saved, toggleLike, toggleSave, notify, offlinePreview } = useApp()
  const compact = width < 320
  return (
    <View testID="post-overlay" pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View style={[s.actions, { bottom: bottom + 14 }, compact && { gap: 4 }]}>
        {post.market && (
          <Pressable
            testID="invest-post"
            accessibilityRole="button"
            accessibilityLabel="Back this post"
            accessibilityHint="Open this post's SKR market"
            onPress={() => onBack(post)}
            style={({ pressed }) => [s.invest, pressed && { opacity: 0.8 }]}
          >
            <Image
              source={require('../../assets/brand/eye.png')}
              style={{ width: 29, height: 29 }}
              resizeMode="contain"
            />
          </Pressable>
        )}
        <Action
          compact={compact}
          icon={liked.includes(post.id) ? 'heart' : 'heart-outline'}
          label={formatCount(post.likes + (offlinePreview && post.sample && liked.includes(post.id) ? 1 : 0))}
          a11y="Like post"
          selected={liked.includes(post.id)}
          color={liked.includes(post.id) ? c.pink : c.cream}
          onPress={() => toggleLike(post.id)}
        />
        <Action
          compact={compact}
          icon="chatbubble-ellipses-outline"
          label={post.source ? 'Discuss' : `${post.comments}`}
          a11y="Open comments"
          onPress={() => onComments(post)}
        />
        <Action
          compact={compact}
          icon={saved.includes(post.id) ? 'bookmark' : 'bookmark-outline'}
          label={saved.includes(post.id) ? 'Saved' : 'Save'}
          a11y="Save post"
          selected={saved.includes(post.id)}
          color={saved.includes(post.id) ? c.lime : c.cream}
          onPress={() => {
            toggleSave(post.id)
            notify(saved.includes(post.id) ? 'Removed from your saved posts' : 'Saved to your collection')
          }}
        />
        <Action
          compact={compact}
          icon="arrow-redo-outline"
          label="Share"
          onPress={() => {
            void Share.share({
              message: `${post.caption}\n${post.source ? `${post.source.url}\n` : ''}Discover it on Clout. Seek the best content, win SKR`,
            }).catch(() => notify('Sharing is unavailable in this browser.'))
          }}
        />
      </View>
      <View pointerEvents="box-none" style={[s.caption, { bottom: bottom + 14 }]}>
        {prediction && <CallChip prediction={prediction} onPress={() => onCall(prediction)} />}
      </View>
    </View>
  )
}
function CallChip({ prediction, onPress }: { prediction: PredictionView; onPress: () => void }) {
  const [now, setNow] = useState(MODULE_STARTED_AT)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const phase = normalizedPredictionPhase(prediction.phase)
  const meta =
    phase === 'prediction'
      ? `CALL IT · ${formatPercentBps(prediction.yesBps)} YES · LOCKS ${compactRemaining(prediction.predictionClosesAt, now)}`
      : phase === 'observation'
        ? `LOCKED · ${formatPercentBps(prediction.yesBps)} YES · RESULT ${compactRemaining(prediction.observationEndsAt, now)}`
        : phase === 'resolving'
          ? 'REVIEW · CHECKING EVIDENCE'
          : phase === 'void'
            ? 'VOID · STAKES RETURNED'
            : `RESULT · ${(prediction.outcome ?? 'pending').toUpperCase()}`
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${prediction.title}. ${meta}. Open Clout Call.`}
      onPress={onPress}
      style={s.callChip}
    >
      <Icon name="flash" size={13} color={c.ink} />
      <View style={s.callChipCopy}>
        <Txt numberOfLines={2} style={s.callChipTitle}>
          {prediction.title}
        </Txt>
        <Txt numberOfLines={1} style={s.callChipMeta}>
          {meta}
        </Txt>
      </View>
    </Pressable>
  )
}
function sourcePlatform(url: string) {
  const normalized = url.toLowerCase()
  if (normalized.includes('youtube.com/') || normalized.includes('youtu.be/')) return 'YouTube Shorts'
  if (normalized.includes('x.com/') || normalized.includes('twitter.com/')) return 'X'
  return 'Original'
}
function formatCount(value: number) {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}K` : `${value}`
}
function Action({
  icon,
  label,
  a11y,
  color = c.cream,
  selected,
  compact,
  onPress,
}: {
  icon: IconName
  label: string
  a11y?: string
  color?: string
  selected?: boolean
  compact: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      aria-pressed={selected}
      onPress={onPress}
      style={[s.action, compact && { gap: 0 }]}
    >
      <View style={s.actionIcon}>
        <Icon name={icon} size={26} color={color} />
      </View>
      <Txt style={[s.actionText, compact && { lineHeight: 14 }]}>{label}</Txt>
    </Pressable>
  )
}
const s = StyleSheet.create({
  root: { flex: 1, width: '100%', minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  refreshing: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    backgroundColor: '#000',
  },
  refreshingText: { color: c.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
  speedBadge: {
    position: 'absolute',
    top: 78,
    alignSelf: 'center',
    zIndex: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 17,
    backgroundColor: c.lime,
  },
  speedBadgeText: { color: c.ink, fontSize: 12, fontWeight: '900' },
  detailsOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 30,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    backgroundColor: 'rgba(0,0,0,.58)',
  },
  detailsCard: {
    width: '100%',
    maxWidth: 390,
    maxHeight: '72%',
    paddingHorizontal: 18,
    paddingVertical: 18,
    borderRadius: 22,
    gap: 14,
    backgroundColor: 'rgba(21,18,28,.97)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,.18)',
  },
  detailsTitle: { color: c.cream, fontSize: 18, lineHeight: 23, fontWeight: '900' },
  detailsCreator: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  detailsCreatorName: { color: c.cream, fontSize: 15, lineHeight: 19, fontWeight: '900' },
  detailsSource: { color: c.muted, fontSize: 11, lineHeight: 15, fontWeight: '700' },
  detailsScroll: { flexShrink: 1 },
  detailsCaption: { color: c.cream, fontSize: 15, lineHeight: 22, fontWeight: '600', marginBottom: 16 },
  detailsRows: { gap: 12, paddingVertical: 14, borderTopWidth: 1, borderTopColor: c.line },
  detailsRow: { minHeight: 24, flexDirection: 'row', alignItems: 'center', gap: 9 },
  detailsRowLabel: { width: 62, color: c.muted, fontSize: 11, lineHeight: 16, fontWeight: '700' },
  detailsRowValue: {
    flex: 1,
    color: c.cream,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '700',
    textAlign: 'right',
  },
  detailsEngagement: {
    flexDirection: 'row',
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  detailsOriginal: {
    minHeight: 48,
    marginTop: 2,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: c.lime,
  },
  detailsOriginalText: { color: c.ink, fontSize: 13, lineHeight: 18, fontWeight: '900' },
  detailsBack: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' },
  detailsBackText: { color: c.cream, fontSize: 12, lineHeight: 17, fontWeight: '800' },
  profileHero: { alignItems: 'center', gap: 4 },
  profileName: { color: c.cream, fontSize: 21, lineHeight: 27, fontWeight: '900', marginTop: 4 },
  profileTag: { color: c.muted, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  profileStats: { flexDirection: 'row', paddingVertical: 8 },
  profileStat: { flex: 1, alignItems: 'center', gap: 1 },
  profileStatValue: { color: c.cream, fontSize: 15, lineHeight: 20, fontWeight: '900' },
  profileStatLabel: { color: c.muted, fontSize: 10, lineHeight: 14, fontWeight: '700' },
  profileFollow: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.lime,
  },
  profileFollowing: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line },
  profileFollowText: { color: c.ink, fontSize: 13, lineHeight: 18, fontWeight: '900' },
  profileGrid: { flexDirection: 'row', gap: 7 },
  profilePost: {
    flex: 1,
    aspectRatio: 0.72,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: c.surface,
  },
  stage: { backgroundColor: c.surface, borderRadius: 22, overflow: 'hidden' },
  tabs: {
    position: 'absolute',
    left: 16,
    right: 12,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 0,
  },
  tabList: { gap: 12, alignItems: 'center' },
  tab: { height: 48, minWidth: 48, justifyContent: 'center' },
  tabText: { fontWeight: '700', color: c.muted, fontSize: 14 },
  tabUnderline: {
    position: 'absolute',
    bottom: 1,
    height: 3,
    backgroundColor: c.pink,
    left: 0,
    right: 0,
    borderRadius: 4,
  },
  sound: {
    flexShrink: 0,
    backgroundColor: 'rgba(21,18,28,.45)',
    borderRadius: 24,
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  play: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  playCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(21,18,28,.45)',
  },
  actions: { position: 'absolute', right: 10, gap: 8 },
  invest: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: c.lime,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  action: { alignItems: 'center', gap: 2, minWidth: 48 },
  actionIcon: {
    backgroundColor: 'rgba(21,18,28,.65)',
    borderRadius: 24,
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 11,
    lineHeight: 17,
    fontWeight: '700',
    backgroundColor: 'rgba(21,18,28,.72)',
    borderRadius: 5,
    paddingHorizontal: 4,
  },
  caption: { position: 'absolute', left: 16, right: 78 },
  callChip: {
    minHeight: 50,
    maxWidth: '100%',
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: c.lime,
  },
  callChipCopy: { flexShrink: 1, gap: 1 },
  callChipTitle: { color: c.ink, fontSize: 12, lineHeight: 15, fontWeight: '900' },
  callChipMeta: { color: c.ink, fontSize: 9, lineHeight: 12, fontWeight: '800' },
  noFollowing: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 18, padding: 30 },
})
