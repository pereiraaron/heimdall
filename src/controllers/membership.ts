import { Response } from "express";
import { Types } from "mongoose";
import { User, UserProjectMembership } from "../models";
import { AuthRequest, MembershipRole, MembershipStatus, canManageRole } from "../types";
import { cleanupOrphanedUser } from "../services/cleanupUserData";
import { parsePagination } from "../utils/pagination";
import { isNonEmptyString } from "../utils/validation";

export const getProjectMembers = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const { page, limit, skip, after, includeCount } = parsePagination(req.query);

    const filter = {
      projectId,
      status: { $in: [MembershipStatus.Active, MembershipStatus.Pending] },
    };

    const [members, total] = await Promise.all([
      UserProjectMembership.find(after ? { ...filter, _id: { $gt: after } } : filter)
        .select("userId role status joinedAt invitedBy createdAt updatedAt")
        .populate("userId", "email username")
        .sort({ _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      includeCount ? UserProjectMembership.countDocuments(filter) : Promise.resolve(undefined),
    ]);

    const nextCursor = members.length === limit ? String(members[members.length - 1]._id) : null;

    res.status(200).json({ members, page, limit, total, nextCursor });
  } catch (error) {
    res.status(500).json({ message: "Error fetching members" });
  }
};

export const getMemberById = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const { userId } = req.params;

    const membership = await UserProjectMembership.findOne({
      userId,
      projectId,
    })
      .populate("userId", "email username")
      .lean();

    if (!membership) {
      res.status(404).json({ message: "Member not found" });
      return;
    }

    res.status(200).json(membership);
  } catch (error) {
    res.status(500).json({ message: "Error fetching member" });
  }
};

export const inviteMember = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const inviterId = req.user?.id;
    const inviterRole = req.user?.role as MembershipRole;
    const { email, role = MembershipRole.Member } = req.body;

    if (!isNonEmptyString(email)) {
      res.status(400).json({ message: "Email is required" });
      return;
    }

    // Check if inviter can assign this role
    if (!canManageRole(inviterRole, role as MembershipRole)) {
      res.status(403).json({ message: "Cannot assign a role equal or higher than your own" });
      return;
    }

    // Find or create user. Invited users get no password — they sign in with
    // a passkey or social login. (A random one would cost a bcrypt hash for a
    // secret nobody knows, and would count as a usable sign-in method.)
    const existingUser = await User.findOne({ email }).select("_id").lean();
    const userId = existingUser?._id ?? (await User.create({ email }))._id;

    // Check if membership already exists
    const existingMembership = await UserProjectMembership.findOne({
      userId,
      projectId,
    });

    if (existingMembership) {
      if (existingMembership.status === MembershipStatus.Active) {
        res.status(400).json({ message: "User is already a member" });
        return;
      }
      if (existingMembership.status === MembershipStatus.Pending) {
        res.status(400).json({ message: "Invitation already sent" });
        return;
      }
      // Reactivate suspended membership
      existingMembership.status = MembershipStatus.Pending;
      existingMembership.role = role;
      existingMembership.invitedBy = inviterId ? new Types.ObjectId(inviterId) : undefined;
      await existingMembership.save();
      res.status(200).json({ message: "Invitation resent", membership: existingMembership });
      return;
    }

    const membership = await UserProjectMembership.create({
      userId,
      projectId,
      role,
      status: MembershipStatus.Pending,
      invitedBy: inviterId,
    });

    res.status(201).json({ message: "Invitation sent", membership });
  } catch (error) {
    res.status(500).json({ message: "Error inviting member" });
  }
};

export const updateMemberRole = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const actorRole = req.user?.role as MembershipRole;
    const { userId } = req.params;
    const { role: newRole } = req.body;

    if (!newRole) {
      res.status(400).json({ message: "Role is required" });
      return;
    }

    const membership = await UserProjectMembership.findOne({
      userId,
      projectId,
    });

    if (!membership) {
      res.status(404).json({ message: "Member not found" });
      return;
    }

    // Cannot modify owner
    if (membership.role === MembershipRole.Owner) {
      res.status(403).json({ message: "Cannot modify owner's role" });
      return;
    }

    // Check if actor can manage this member's current role
    if (!canManageRole(actorRole, membership.role as MembershipRole)) {
      res.status(403).json({ message: "Cannot modify a member with equal or higher role" });
      return;
    }

    // Check if actor can assign the new role
    if (!canManageRole(actorRole, newRole as MembershipRole)) {
      res.status(403).json({ message: "Cannot assign a role equal or higher than your own" });
      return;
    }

    membership.role = newRole;
    await membership.save();

    res.status(200).json({ message: "Role updated", membership });
  } catch (error) {
    res.status(500).json({ message: "Error updating role" });
  }
};

export const removeMember = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const actorRole = req.user?.role as MembershipRole;
    const actorId = req.user?.id;
    const { userId } = req.params;

    const membership = await UserProjectMembership.findOne({
      userId,
      projectId,
    });

    if (!membership) {
      res.status(404).json({ message: "Member not found" });
      return;
    }

    // Cannot remove owner
    if (membership.role === MembershipRole.Owner) {
      res.status(403).json({ message: "Cannot remove the owner" });
      return;
    }

    // Cannot remove self (except for leaving)
    if (membership.userId.toString() === actorId && actorRole !== MembershipRole.Member) {
      res.status(400).json({ message: "Use leave endpoint to remove yourself" });
      return;
    }

    // Check if actor can manage this member
    if (!canManageRole(actorRole, membership.role as MembershipRole)) {
      res.status(403).json({ message: "Cannot remove a member with equal or higher role" });
      return;
    }

    await UserProjectMembership.deleteOne({ _id: membership._id });
    await cleanupOrphanedUser(userId);

    res.status(200).json({ message: "Member removed" });
  } catch (error) {
    res.status(500).json({ message: "Error removing member" });
  }
};

export const leaveProject = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const userId = req.user?.id;

    // Owner cannot leave without transferring ownership — enforced in the
    // filter so the happy path is a single round trip.
    const { deletedCount } = await UserProjectMembership.deleteOne({
      userId,
      projectId,
      role: { $ne: MembershipRole.Owner },
    });

    if (deletedCount === 0) {
      // Nothing deleted: either there is no membership, or it is the owner's.
      const isOwner = await UserProjectMembership.exists({ userId, projectId });
      if (isOwner) {
        res.status(403).json({ message: "Owner must transfer ownership before leaving" });
      } else {
        res.status(404).json({ message: "Membership not found" });
      }
      return;
    }

    await cleanupOrphanedUser(userId!);

    res.status(200).json({ message: "Successfully left the project" });
  } catch (error) {
    res.status(500).json({ message: "Error leaving project" });
  }
};

export const acceptInvitation = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const userId = req.user?.id;

    const membership = await UserProjectMembership.findOneAndUpdate(
      { userId, projectId, status: MembershipStatus.Pending },
      { $set: { status: MembershipStatus.Active, joinedAt: new Date() } },
      { new: true }
    );

    if (!membership) {
      res.status(404).json({ message: "Pending invitation not found" });
      return;
    }

    res.status(200).json({ message: "Invitation accepted", membership });
  } catch (error) {
    res.status(500).json({ message: "Error accepting invitation" });
  }
};

export const updateMemberMetadata = async (req: AuthRequest, res: Response) => {
  try {
    const projectId = req.user?.projectId;
    const userId = req.user?.id;
    const { metadata } = req.body;

    const membership = await UserProjectMembership.findOneAndUpdate(
      { userId, projectId, status: MembershipStatus.Active },
      { $set: { metadata } },
      { new: true }
    );

    if (!membership) {
      res.status(404).json({ message: "Membership not found" });
      return;
    }

    res.status(200).json({ message: "Metadata updated", membership });
  } catch (error) {
    res.status(500).json({ message: "Error updating metadata" });
  }
};
