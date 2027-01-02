import type { PluginServices } from "../../../../stores"
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  NavEntryPositionPreferences,
  showModal,
  SteamSpinner,
  Tabs,
  TextField,
  ToggleField,
  useParams,
} from "@decky/ui"
import { useMachine } from "@zag-js/react"
import { type ReactNode, useEffect, useState } from "react"
import { ActionMenuButton } from "../../../../components/action-menu-button"
import { CreateLaunchOptionForm } from "../../../../components/create-launch-option-form"
import { LaunchOptionFocusList } from "../../../../components/launch-option-focus"
import {
  useConfirmation,
  usePlugin,
} from "../../../../components/plugin-provider"
import { UpdateLaunchOptionForm } from "../../../../components/update-launch-option-form"
import { UpdateLaunchOptionGroupForm } from "../../../../components/update-launch-option-group-form"
import {
  activeViewId,
  hiddenViewId,
  appLaunchOptionsMachine,
  connectAppLaunchOptions,
} from "launch-options-core/machines"
import { AppPresets } from "../../../app-presets/app-presets"
import { AddLaunchOptionRow } from "../../components/add-launch-option-row"
import { InactiveAutoManageWarning } from "../../components/inactive-auto-manage-warning"
import {
  LaunchOptionList,
  optionLabel,
} from "../../components/launch-option-list"
import { LaunchOptionsBackupsModal } from "../../components/launch-options-backups-modal"
import { ModalWrapper } from "../../components/modal-wrapper"

type AppApi = ReturnType<typeof connectAppLaunchOptions>

function applyDisabled(api: AppApi) {
  return (
    api.state !== "ready" ||
    api.readOnly ||
    api.automaticApplyPending ||
    !!api.pendingConfirmation
  )
}

// Keep badge styling local: Steam beta no longer exports its TabCount CSS map.
const tabCountStyle = {
  marginLeft: 4,
  padding: "0 6px",
  borderRadius: 2,
  background: "rgba(255, 255, 255, 0.2)",
  fontSize: 12,
  lineHeight: "18px",
}

function confirmationDialog(pending: AppApi["pendingConfirmation"]) {
  if (!pending) return null
  switch (pending.type) {
    case "renameGroup":
      return {
        title: "Edit group",
        description: pending.nextGroup
          ? `Move all launch options from "${pending.group}" to "${pending.nextGroup}"?`
          : `Ungroup all launch options in "${pending.group}"?`,
        okText: "Save",
      }
    case "deleteGroup":
      return {
        title: "Delete group",
        description: `Do you want to delete all ${pending.ids.length} launch option${pending.ids.length === 1 ? "" : "s"} in the "${pending.group}" group?`,
        okText: "Delete",
      }
    case "deleteOption":
      return pending.valueId
        ? {
            title: "Remove launch options",
            description: `Do you want to remove ${pending.ids.length} launch option${pending.ids.length === 1 ? "" : "s"}?`,
          }
        : {
            title: "Remove launch option",
            description: `Do you want to remove the "${pending.name || "Unnamed"}" launch option?`,
          }
    case "resetSelection":
      return {
        title: "Reset launch options selection",
        description:
          "Do you want to reset the launch options selection for this app?",
        okText: "Reset",
        cancelFirst: true,
      }
    case "deleteAllBackups":
      return {
        title: "Delete original launch options backups",
        description:
          "Do you want to delete all original launch options backups for this app?",
      }
  }
}

function showForm(
  services: PluginServices,
  title: string,
  render: (close: () => void) => ReactNode,
) {
  const close = () => modal.Close()
  const modal = showModal(
    <ModalWrapper services={services} title={title} onClose={close}>
      {render(close)}
    </ModalWrapper>,
  )
}

function OptionsTab({
  api,
  id,
  group,
}: {
  api: AppApi
  id: string
  group?: string
}) {
  const { services } = usePlugin()
  const [focusTarget, setFocusTarget] = useState<{
    id: string
    version: number
  }>()
  const listProps = {
    api,
    focusTargetId: focusTarget?.id,
    onFocusTarget: (id: string) =>
      setFocusTarget((target) => ({
        id,
        version: (target?.version ?? 0) + 1,
      })),
    onEdit: (id: string) =>
      showForm(services, "Edit launch option", (close) => (
        <UpdateLaunchOptionForm id={id} onDelete={close} deleteByValueId />
      )),
  }

  const activeOnly = id === activeViewId
  const original = api.capabilities.originalLaunchOptions && (
    <Field childrenLayout="below" label="Original launch options">
      <TextField
        value={api.originalLaunchOptions}
        disabled={api.readOnly}
        onChange={(event) => api.setOriginalLaunchOptions(event.target.value)}
      />
    </Field>
  )

  return (
    <LaunchOptionFocusList
      key={focusTarget?.version ?? 0}
      style={{ height: "100%" }}
    >
      {api.showInactiveAutoManageWarning && (
        <InactiveAutoManageWarning
          message={api.inactiveMessage}
          onApply={api.showApply ? api.apply : undefined}
          disabled={applyDisabled(api)}
        />
      )}
      <AddLaunchOptionRow
        onAdd={() =>
          showForm(services, "Add launch option", (close) => (
            <CreateLaunchOptionForm
              defaultValue={{
                enableGlobally: id === "global",
                ...(group ? { group } : {}),
              }}
              onSubmit={close}
            />
          ))
        }
        actions={
          group
            ? [
                {
                  label: "Edit",
                  onSelected: () =>
                    showForm(services, "Edit group", (close) => (
                      <UpdateLaunchOptionGroupForm
                        group={group}
                        onSubmit={(nextGroup) => {
                          close()
                          api.renameGroup(group, nextGroup)
                        }}
                      />
                    )),
                },
                {
                  label: "Delete",
                  tone: "destructive",
                  onSelected: () => api.requestDeleteGroup(group),
                },
              ]
            : undefined
        }
      />
      {id === "local" && original}
      {activeOnly || group ? (
        api.groupSectionOrder.map((scope) => {
          const items = group
            ? api.groupedItems[group][scope]
            : api.activeItems(scope)
          const activeOriginal =
            activeOnly &&
            scope === "local" &&
            !!api.originalLaunchOptions.trim() &&
            original
          if (!items.length && !activeOriginal) return null
          return (
            <div key={scope}>
              <div style={{ marginTop: "16px" }}>
                <strong>{scope === "local" ? "Local" : "Global"}</strong>
              </div>
              {activeOriginal}
              <LaunchOptionList
                {...listProps}
                items={items}
                showGroup={activeOnly}
              />
            </div>
          )
        })
      ) : (
        <LaunchOptionList
          {...listProps}
          items={id === "local" ? api.localItems : api.globalItems}
        />
      )}
    </LaunchOptionFocusList>
  )
}

function HiddenTab({ api }: { api: AppApi }) {
  if (!api.hiddenItems.length)
    return <div style={{ textAlign: "center" }}>No hidden launch options.</div>
  return (
    <LaunchOptionFocusList style={{ height: "100%" }}>
      {api.hiddenItems.map(({ launchOption: item, hasHiddenChildren }) => (
        <Field
          key={item.id}
          label={optionLabel(item.name || "Unnamed", item.group)}
          childrenLayout="inline"
          childrenContainerWidth="max"
        >
          <Focusable
            style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
          >
            {hasHiddenChildren && (
              <DialogButton
                style={{ minWidth: "initial", width: "auto" }}
                disabled={applyDisabled(api)}
                onClick={() => api.unhideOption(item, true)}
              >
                Unhide with children
              </DialogButton>
            )}
            <DialogButton
              style={{ minWidth: "initial", width: "auto" }}
              disabled={applyDisabled(api)}
              onClick={() => api.unhideOption(item)}
            >
              Unhide
            </DialogButton>
          </Focusable>
        </Field>
      ))}
    </LaunchOptionFocusList>
  )
}

function AdvancedTab({ api }: { api: AppApi }) {
  const { services } = usePlugin()
  const busy = api.state === "applying" || api.readOnly
  const current = (
    <div>
      <strong>Current:</strong>{" "}
      {api.waitingForApp
        ? "Waiting for Steam..."
        : api.currentCommand.trim() || "(empty)"}
    </div>
  )
  const commands = (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {current}
      {api.capabilities.originalLaunchOptions && (
        <div>
          <strong>Original:</strong>{" "}
          {api.originalLaunchOptions.trim() || "(empty)"}
        </div>
      )}
    </div>
  )
  return (
    <Focusable
      navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
      style={{ height: "100%" }}
    >
      {api.capabilities.autoManage && (
        <ToggleField
          checked={api.disableAutoManage}
          disabled={busy}
          onChange={api.setDisableAutoManage}
          description={
            'Decky Launch Options will not manage the "Launch Options" field for this app'
          }
          label={'Disable "Auto-manage Launch Options" for this app'}
          bottomSeparator="none"
        />
      )}
      {api.showApply && (
        <ButtonItem
          label="Apply DLO command for this app"
          description={current}
          indentLevel={1}
          disabled={applyDisabled(api)}
          onClick={api.apply}
        >
          Apply
        </ButtonItem>
      )}
      {api.showRevert && (
        <ButtonItem
          label="Revert app launch options to original value"
          description={commands}
          indentLevel={1}
          disabled={busy || !api.canManuallyChange}
          onClick={api.revert}
        >
          Revert
        </ButtonItem>
      )}
      {api.showReset && (
        <ButtonItem
          label="Reset app launch options to empty value"
          description={commands}
          indentLevel={1}
          disabled={busy || !api.canManuallyChange}
          onClick={api.reset}
        >
          Reset
        </ButtonItem>
      )}
      {api.capabilities.overrideCommand && (
        <ToggleField
          checked={api.overrideCommandEnabled}
          disabled={busy}
          onChange={api.setOverrideCommandEnabled}
          description="Replace the default command for this app"
          label="Enable %command% override"
          bottomSeparator="none"
        />
      )}
      {api.overrideCommandEnabled && (
        <Field
          childrenLayout="below"
          label="Override command"
          description="A value is required to enable override"
          indentLevel={1}
        >
          <Focusable
            style={{
              display: "grid",
              gap: 10,
              gridTemplateColumns: "minmax(0, 1fr) auto",
            }}
          >
            <TextField
              {...{ placeholder: "/path/to/another/app.extension" }}
              style={{ width: "100%" }}
              disabled={busy}
              value={api.overrideCommand}
              onChange={(event) => api.setOverrideCommand(event.target.value)}
            />
            <DialogButton
              style={{ minWidth: "initial", width: "initial" }}
              disabled={busy || !api.canBrowseOverride}
              onClick={api.browseOverride}
            >
              Browse
            </DialogButton>
          </Focusable>
        </Field>
      )}
      {api.capabilities.backups && (
        <Field
          label="Original launch options backups"
          description="Show backed up original launch options"
          childrenLayout="inline"
        >
          <ActionMenuButton
            label="Backups actions"
            actions={[
              {
                label: "Show",
                onSelected: () =>
                  showForm(
                    services,
                    "Original launch options backups",
                    (close) => (
                      <LaunchOptionsBackupsModal
                        profileKey={api.profileKey}
                        onRestored={close}
                      />
                    ),
                  ),
              },
              {
                label: "Delete all",
                tone: "destructive",
                onSelected: api.requestDeleteAllBackups,
              },
            ]}
          />
        </Field>
      )}
      <ButtonItem
        label="Reset launch options selection"
        disabled={busy}
        onClick={api.resetSelection}
      >
        Reset
      </ButtonItem>
    </Focusable>
  )
}

export function AppLaunchOptionsPage() {
  const { appid } = useParams<{ appid: string }>()
  // A route change needs a fresh app subscription and focus history.
  return <AppLaunchOptions key={appid} appId={appid} />
}

function appName(appId: string) {
  try {
    return window.appStore?.GetAppOverviewByAppID?.(Number(appId))?.display_name
  } catch {
    // Steam's overview can be unavailable while the library is loading.
    return undefined
  }
}

function AppLaunchOptions({ appId }: { appId: string }) {
  const { settings, preferences, store, platform, sync, onNotify } = usePlugin()
  const service = useMachine(appLaunchOptionsMachine, {
    appId,
    appName: appName(appId),
    settings,
    loadSettings: false,
    preferences,
    store,
    platform,
    sync,
    onNotify,
  })
  const api = connectAppLaunchOptions(service)
  useConfirmation(api, confirmationDialog(api.pendingConfirmation))

  // Steam needs the old controls unmounted briefly to release gamepad focus.
  const [readyToShow, setReadyToShow] = useState(true)
  useEffect(() => {
    setReadyToShow(false)
    const timeout = window.setTimeout(() => setReadyToShow(true), 100)
    return () => window.clearTimeout(timeout)
  }, [api.activeTab])

  if (api.state === "loading") {
    return <SteamSpinner width="100%" height="100%" />
  }

  function optionsTab(id: string, title: string, group?: string) {
    return {
      id,
      title,
      content: readyToShow && (
        <OptionsTab key={id} api={api} id={id} group={group} />
      ),
      renderTabAddon: () => (
        <span style={tabCountStyle}>{api.tabCounts[id]}</span>
      ),
    }
  }

  return (
    <div
      style={{
        marginTop: "40px",
        height: "calc(100% - 40px - 42px)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div style={{ flex: 1, minHeight: 0 }}>
        <Tabs
          activeTab={api.activeTab}
          onShowTab={api.selectTab}
          autoFocusContents
          tabs={[
            {
              id: "__advanced",
              title: "Advanced",
              content: readyToShow && <AdvancedTab api={api} />,
            },
            {
              id: "__presets",
              title: "Presets",
              content: readyToShow && (
                <AppPresets
                  key={appId}
                  appid={appId}
                  onReset={api.resetSelection}
                />
              ),
            },
            optionsTab(activeViewId, "Active"),
            optionsTab("local", "Local"),
            optionsTab("global", "Global"),
            ...api.groups.map((group) =>
              optionsTab(api.groupTabId(group), group, group),
            ),
            {
              id: hiddenViewId,
              title: "Hidden",
              content: readyToShow && <HiddenTab api={api} />,
            },
          ]}
        />
      </div>
    </div>
  )
}
